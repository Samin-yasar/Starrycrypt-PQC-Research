#!/usr/bin/env python3
"""
StarryCrypt-PQC — Hypothesis Testing & Statistical Analysis
=============================================================
Performs statistical tests on telemetry data to compare WASM and Pure JS.

Primary analysis (paired per-target, avoiding pseudoreplication):
  - Aggregates replicates to per-target means grouped by
    (os_name, browser_name, device_model)
  - Evaluates BOTH the primary metric (decomposed ML-KEM-768 crypto core:
    KeyGen + Encaps + Decaps) and the secondary metric (total handshake latency)
  - Paired t-test on log-latency (exact two-sided p-value)
  - Wilcoxon signed-rank test on per-target pairs (exact p-value for n <= 25)
  - Geometric mean of per-target speedups with 95% t-interval and seeded
    percentile bootstrap CI (10,000 resamples, seed=42)

Supplemental pooled session-level analysis (retained for backward comparison):
  - Shapiro-Wilk normality check (when scipy is installed)
  - Welch's t-test (unequal variance)
  - Mann-Whitney U test (non-parametric rank-sum)
"""

from __future__ import annotations

import argparse
import collections
import csv
import glob
import math
import os
import random
import re
import sys
from datetime import datetime, timezone
from typing import Any

try:
    from scipy import stats as scipy_stats  # type: ignore
except ImportError:
    scipy_stats = None

DATE_RE = re.compile(r"(\d{4}-\d{2}-\d{2})")
TARGET_KEY_COLS = ("os_name", "browser_name", "device_model")
CORE_PHASE_COLS = ("mlkem_keygen_mean", "mlkem_encaps_mean", "mlkem_decaps_mean")


def _file_rank(path: str) -> tuple[str, int, int, str]:
    name = os.path.basename(path).lower()
    m = DATE_RE.search(name)
    date_key = m.group(1) if m else "0000-00-00"
    is_v3 = 1 if "v3" in name else 0
    is_clean = 1 if "clean" in name else 0
    return (date_key, is_v3, is_clean, name)


def find_data_file(explicit_path: str | None = None) -> str:
    if explicit_path:
        if not os.path.isfile(explicit_path):
            print(f"ERROR: Telemetry CSV not found: {explicit_path}", file=sys.stderr)
            sys.exit(1)
        return explicit_path

    pattern = os.path.join(os.path.dirname(__file__), "..", "performance_data", "starrycrypt_telemetry_*.csv")
    files = glob.glob(pattern)
    if not files:
        print("ERROR: No telemetry CSV found in performance_data/", file=sys.stderr)
        sys.exit(1)
    files.sort(key=_file_rank)
    return files[-1]


def _parse_iso_utc(raw: str) -> datetime | None:
    s = (raw or "").strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _to_float(val: Any) -> float | None:
    if val is None:
        return None
    s = str(val).strip()
    if not s:
        return None
    try:
        x = float(s)
    except ValueError:
        return None
    return x if math.isfinite(x) else None


def load_and_validate_rows(data_file: str, mode: str = "warm", since: str | None = None) -> list[dict[str, Any]]:
    try:
        with open(data_file, "r", encoding="utf-8", newline="") as f:
            reader = csv.DictReader(f)
            fieldnames = set(reader.fieldnames or [])
            rows = list(reader)
    except Exception as e:
        print(f"ERROR: Failed to read CSV '{data_file}': {e}", file=sys.stderr)
        sys.exit(1)

    required = {"implementation", "total_handshake_mean"}
    missing = sorted(required - fieldnames)
    if missing:
        print(f"ERROR: Missing required column(s) in '{data_file}': {', '.join(missing)}", file=sys.stderr)
        sys.exit(1)

    if since:
        if "created_at" not in fieldnames:
            print("ERROR: --since requires a 'created_at' column in the CSV.", file=sys.stderr)
            sys.exit(1)
        cutoff = _parse_iso_utc(since)
        if cutoff is None:
            print(f"ERROR: Invalid --since timestamp: {since}", file=sys.stderr)
            sys.exit(1)
        filtered = []
        for r in rows:
            ts = _parse_iso_utc(r.get("created_at", ""))
            if ts is not None and ts >= cutoff:
                filtered.append(r)
        rows = filtered

    if mode != "all" and "benchmark_mode" in fieldnames:
        rows = [r for r in rows if (r.get("benchmark_mode") or "").strip() == mode]

    # Exclude historical v2 Chrome 87 macOS outlier if present
    if {"browser_name", "browser_version", "os_name"}.issubset(fieldnames):
        rows = [
            r
            for r in rows
            if not (
                r.get("browser_name") == "Chrome"
                and str(r.get("browser_version", "")).startswith("87")
                and r.get("os_name") == "macOS"
            )
        ]

    valid_rows: list[dict[str, Any]] = []
    bad_rows = 0
    has_core_cols = set(CORE_PHASE_COLS).issubset(fieldnames)
    for r in rows:
        tot = _to_float(r.get("total_handshake_mean"))
        if tot is None:
            bad_rows += 1
            continue
        parsed = dict(r)
        parsed["_total_handshake_mean"] = tot
        if has_core_cols:
            kg = _to_float(r.get("mlkem_keygen_mean"))
            en = _to_float(r.get("mlkem_encaps_mean"))
            de = _to_float(r.get("mlkem_decaps_mean"))
            parsed["_crypto_core_mean"] = (kg + en + de) if (kg is not None and en is not None and de is not None) else None
        else:
            parsed["_crypto_core_mean"] = None
        valid_rows.append(parsed)

    if bad_rows:
        print(f"WARNING: Dropping {bad_rows} row(s) with non-numeric/missing total_handshake_mean.", file=sys.stderr)

    if "aead_match" in fieldnames:
        n_false = sum(1 for r in valid_rows if str(r.get("aead_match", "")).strip().lower() in ("false", "f", "0"))
        n_null = sum(1 for r in valid_rows if str(r.get("aead_match", "")).strip() == "")
        if n_false or n_null:
            print(f"WARNING: AEAD check summary — false={n_false}, null={n_null} (total={len(valid_rows)}).", file=sys.stderr)

    return valid_rows


# ── Exact Statistical Primitives (stdlib-compatible) ─────────────────────────

def _mean(xs: list[float]) -> float:
    return sum(xs) / len(xs)


def _median(xs: list[float]) -> float:
    s = sorted(xs)
    m = len(s) // 2
    return s[m] if len(s) % 2 else 0.5 * (s[m - 1] + s[m])


def _sample_std(xs: list[float]) -> float:
    n = len(xs)
    if n < 2:
        return 0.0
    m = _mean(xs)
    return math.sqrt(sum((x - m) ** 2 for x in xs) / (n - 1))


def _betacf(a: float, b: float, x: float) -> float:
    """Continued fraction for regularized incomplete beta I_x(a, b) (Lentz)."""
    max_iter = 200
    eps = 3.0e-12
    fpmin = 1.0e-30
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < fpmin:
        d = fpmin
    d = 1.0 / d
    h = d
    for m in range(1, max_iter + 1):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break
    return h


def _reg_inc_beta(a: float, b: float, x: float) -> float:
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    bt = math.exp(math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log(1.0 - x))
    if x < (a + 1.0) / (a + b + 2.0):
        return bt * _betacf(a, b, x) / a
    return 1.0 - bt * _betacf(b, a, 1.0 - x) / b


def student_t_two_sided_p(t_stat: float, df: float) -> float:
    if scipy_stats is not None:
        return float(2.0 * scipy_stats.t.sf(abs(t_stat), df))
    x = df / (df + t_stat * t_stat)
    return float(_reg_inc_beta(0.5 * df, 0.5, x))


def student_t_critical_95(df: int) -> float:
    if scipy_stats is not None:
        return float(scipy_stats.t.ppf(0.975, df))
    # Binary search on student_t_two_sided_p(t, df) == 0.05
    lo, hi = 0.0, 200.0
    for _ in range(80):
        mid = 0.5 * (lo + hi)
        if student_t_two_sided_p(mid, df) > 0.05:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def paired_log_ttest(wasm_vals: list[float], js_vals: list[float]) -> dict[str, float]:
    """Paired t-test on d_i = ln(js_i) - ln(wasm_i) = ln(js_i / wasm_i)."""
    n = len(wasm_vals)
    diffs = [math.log(j) - math.log(w) for w, j in zip(wasm_vals, js_vals)]
    mean_d = _mean(diffs)
    sd_d = _sample_std(diffs)
    se_d = sd_d / math.sqrt(n)
    t_stat = mean_d / se_d if se_d > 0 else float("inf")
    df = n - 1
    p_val = student_t_two_sided_p(t_stat, df)
    t_crit = student_t_critical_95(df)
    ci_lo = math.exp(mean_d - t_crit * se_d)
    ci_hi = math.exp(mean_d + t_crit * se_d)
    return {
        "n_pairs": n,
        "df": df,
        "t_stat": t_stat,
        "p_value": p_val,
        "gmean_speedup": math.exp(mean_d),
        "t_ci_lo": ci_lo,
        "t_ci_hi": ci_hi,
    }


def wilcoxon_signed_rank(wasm_vals: list[float], js_vals: list[float]) -> dict[str, Any]:
    """Two-sided Wilcoxon signed-rank test on per-target differences (js_i - wasm_i)."""
    diffs = [j - w for w, j in zip(wasm_vals, js_vals) if (j - w) != 0.0]
    n = len(diffs)
    if n == 0:
        return {"n_nonzero": 0, "w_stat": 0.0, "p_value": 1.0, "method": "degenerate"}

    if scipy_stats is not None:
        res = scipy_stats.wilcoxon(js_vals, wasm_vals, alternative="two-sided", method="auto")
        return {
            "n_nonzero": n,
            "w_stat": float(res.statistic),
            "p_value": float(res.pvalue),
            "method": "scipy",
        }

    # Assign average ranks to |diffs|
    indexed = sorted(enumerate(diffs), key=lambda kv: abs(kv[1]))
    ranks = [0.0] * n
    has_ties = False
    i = 0
    while i < n:
        j = i
        while j + 1 < n and abs(indexed[j + 1][1]) == abs(indexed[i][1]):
            j += 1
        if j > i:
            has_ties = True
        avg_rank = 0.5 * (i + j) + 1.0
        for k in range(i, j + 1):
            ranks[indexed[k][0]] = avg_rank
        i = j + 1

    w_plus = sum(r for d, r in zip(diffs, ranks) if d > 0)
    w_minus = sum(r for d, r in zip(diffs, ranks) if d < 0)
    w_stat = min(w_plus, w_minus)

    if not has_ties and n <= 25:
        # Exact null distribution of W+ via DP over ranks 1..n
        max_sum = n * (n + 1) // 2
        dp = [0] * (max_sum + 1)
        dp[0] = 1
        for r in range(1, n + 1):
            for s in range(max_sum, r - 1, -1):
                dp[s] += dp[s - r]
        tail_count = sum(dp[s] for s in range(0, int(round(w_stat)) + 1))
        p_val = min(1.0, 2.0 * tail_count / (2**n))
        return {"n_nonzero": n, "w_stat": float(w_stat), "p_value": float(p_val), "method": "exact"}

    # Normal approximation fallback for n > 25 or ties
    mean_w = n * (n + 1) / 4.0
    var_w = n * (n + 1) * (2 * n + 1) / 24.0
    z = (w_stat - mean_w + 0.5) / math.sqrt(var_w) if var_w > 0 else 0.0
    p_val = math.erfc(abs(z) / math.sqrt(2.0))
    return {"n_nonzero": n, "w_stat": float(w_stat), "p_value": float(p_val), "method": "normal-approx"}


def bootstrap_gmean_speedup_ci(
    wasm_vals: list[float],
    js_vals: list[float],
    n_boot: int = 10000,
    seed: int = 42,
) -> tuple[float, float]:
    """Seeded 95% percentile bootstrap CI for geometric mean per-target speedup."""
    rng = random.Random(seed)
    log_ratios = [math.log(j / w) for w, j in zip(wasm_vals, js_vals)]
    n = len(log_ratios)
    boots = []
    for _ in range(n_boot):
        sample = [log_ratios[rng.randrange(n)] for _ in range(n)]
        boots.append(math.exp(sum(sample) / n))
    boots.sort()
    return boots[int(0.025 * n_boot)], boots[int(0.975 * n_boot)]


def welch_ttest(x: list[float], y: list[float]) -> tuple[float, float, float]:
    if scipy_stats is not None:
        t_stat, p_val = scipy_stats.ttest_ind(x, y, equal_var=False)
        return float(t_stat), float(p_val), 0.0
    nx, ny = len(x), len(y)
    vx, vy = _sample_std(x) ** 2, _sample_std(y) ** 2
    se = math.sqrt(vx / nx + vy / ny)
    t_stat = (_mean(x) - _mean(y)) / se if se > 0 else 0.0
    df = ((vx / nx + vy / ny) ** 2) / (((vx / nx) ** 2) / (nx - 1) + ((vy / ny) ** 2) / (ny - 1))
    return t_stat, student_t_two_sided_p(t_stat, df), df


def mann_whitney_u(x: list[float], y: list[float]) -> tuple[float, float]:
    if scipy_stats is not None:
        u_stat, p_val = scipy_stats.mannwhitneyu(x, y, alternative="two-sided")
        return float(u_stat), float(p_val)
    combined = [(v, 0) for v in x] + [(v, 1) for v in y]
    combined.sort(key=lambda kv: kv[0])
    nx, ny = len(x), len(y)
    n_tot = nx + ny
    rank_sum_x = 0.0
    tie_term = 0.0
    i = 0
    while i < n_tot:
        j = i
        while j + 1 < n_tot and combined[j + 1][0] == combined[i][0]:
            j += 1
        avg_rank = 0.5 * (i + j) + 1.0
        t = j - i + 1
        if t > 1:
            tie_term += t**3 - t
        for k in range(i, j + 1):
            if combined[k][1] == 0:
                rank_sum_x += avg_rank
        i = j + 1
    u_x = rank_sum_x - nx * (nx + 1) / 2.0
    mean_u = nx * ny / 2.0
    var_u = (nx * ny / 12.0) * ((n_tot + 1) - tie_term / (n_tot * (n_tot - 1)))
    z = (abs(u_x - mean_u) - 0.5) / math.sqrt(var_u) if var_u > 0 else 0.0
    p_val = math.erfc(max(0.0, z) / math.sqrt(2.0))
    return u_x, p_val


# ── Target Aggregation & Reporting ───────────────────────────────────────────

def aggregate_paired_targets(
    rows: list[dict[str, Any]],
    metric_key: str,
) -> list[dict[str, Any]]:
    """Aggregate rows by (os_name, browser_name, device_model) into paired targets."""
    buckets: dict[tuple[str, str, str], dict[str, list[float]]] = collections.defaultdict(
        lambda: {"wasm": [], "pure-js": []}
    )
    for r in rows:
        impl = (r.get("implementation") or "").strip()
        val = r.get(metric_key)
        if impl not in ("wasm", "pure-js") or val is None or val <= 0:
            continue
        target = tuple((r.get(col) or "unknown").strip() for col in TARGET_KEY_COLS)
        buckets[target][impl].append(float(val))

    pairs = []
    for target in sorted(buckets.keys()):
        w_vals = buckets[target]["wasm"]
        j_vals = buckets[target]["pure-js"]
        if w_vals and j_vals:
            w_mean = _mean(w_vals)
            j_mean = _mean(j_vals)
            pairs.append(
                {
                    "target": target,
                    "n_wasm": len(w_vals),
                    "n_js": len(j_vals),
                    "wasm_mean": w_mean,
                    "js_mean": j_mean,
                    "speedup": j_mean / w_mean,
                }
            )
    return pairs


def print_paired_report(label: str, pairs: list[dict[str, Any]], show_table: bool = True) -> dict[str, Any]:
    wasm_means = [p["wasm_mean"] for p in pairs]
    js_means = [p["js_mean"] for p in pairs]
    speedups = [p["speedup"] for p in pairs]

    pt = paired_log_ttest(wasm_means, js_means)
    wx = wilcoxon_signed_rank(wasm_means, js_means)
    boot_lo, boot_hi = bootstrap_gmean_speedup_ci(wasm_means, js_means)

    print(f"\n--- {label} (Paired Targets: n = {len(pairs)}) ---")
    print(f"  Per-target WASM mean:   mean={_mean(wasm_means):.4f} ms, median={_median(wasm_means):.4f} ms")
    print(f"  Per-target Pure JS:     mean={_mean(js_means):.4f} ms, median={_median(js_means):.4f} ms")
    print(f"  Per-target Speedup:     gmean={pt['gmean_speedup']:.2f}x, median={_median(speedups):.2f}x, range=[{min(speedups):.2f}x, {max(speedups):.2f}x]")
    print(f"    95% t-CI (log scale): [{pt['t_ci_lo']:.2f}x, {pt['t_ci_hi']:.2f}x]")
    print(f"    95% bootstrap CI:     [{boot_lo:.2f}x, {boot_hi:.2f}x] (10,000 resamples, seed=42)")
    print(f"  Paired t-test (log):    t({pt['df']}) = {pt['t_stat']:.4f}, p = {pt['p_value']:.4e}")
    print(f"  Wilcoxon signed-rank:   W = {wx['w_stat']:.1f}, p = {wx['p_value']:.4e} ({wx['method']}, n={wx['n_nonzero']})")

    if show_table:
        print("\n  Per-target breakdown:")
        print(f"  {'OS / Browser / Device':<52} {'nW/nJ':>5} {'WASM(ms)':>9} {'JS(ms)':>9} {'Speedup':>8}")
        for p in pairs:
            os_n, br_n, dev_m = p["target"]
            name = f"{os_n} / {br_n} / {dev_m}"
            if len(name) > 52:
                name = name[:49] + "..."
            print(
                f"  {name:<52} {p['n_wasm']:>2}/{p['n_js']:<2} "
                f"{p['wasm_mean']:>9.4f} {p['js_mean']:>9.4f} {p['speedup']:>7.2f}x"
            )

    return {"paired_ttest": pt, "wilcoxon": wx, "boot_ci": (boot_lo, boot_hi), "pairs": pairs}


def run_tests() -> None:
    parser = argparse.ArgumentParser(description="Run paired & pooled hypothesis tests on StarryCrypt-PQC telemetry CSV.")
    parser.add_argument("--file", help="Explicit path to telemetry CSV.")
    parser.add_argument("--since", help="Filter rows to created_at >= TIMESTAMP (ISO-8601 UTC).")
    parser.add_argument(
        "--mode",
        default="warm",
        choices=["warm", "cold", "sustained", "all"],
        help="Benchmark mode filter (default: warm).",
    )
    parser.add_argument("--no-table", action="store_true", help="Omit per-target breakdown table.")
    args = parser.parse_args()

    data_file = find_data_file(args.file)
    print(f"Loading telemetry file for analysis: {data_file}")
    rows = load_and_validate_rows(data_file, mode=args.mode, since=args.since)

    wasm_tot = [r["_total_handshake_mean"] for r in rows if r.get("implementation") == "wasm"]
    js_tot = [r["_total_handshake_mean"] for r in rows if r.get("implementation") == "pure-js"]

    if len(wasm_tot) < 3 or len(js_tot) < 3:
        print(
            f"\nERROR: Insufficient samples to run statistical tests (need >=3 per group; got wasm={len(wasm_tot)}, pure-js={len(js_tot)}).",
            file=sys.stderr,
        )
        sys.exit(1)

    print("\n" + "=" * 72)
    print(" PRIMARY ANALYSIS: PAIRED PER-TARGET TESTS (DECONFOUNDED OF REPLICATES)")
    print("=" * 72)

    core_pairs = aggregate_paired_targets(rows, "_crypto_core_mean")
    if len(core_pairs) >= 3:
        print_paired_report(
            "Primary Metric — Decomposed ML-KEM-768 Crypto Core (KeyGen+Encaps+Decaps)",
            core_pairs,
            show_table=not args.no_table,
        )
    else:
        print("\nWARNING: Insufficient paired targets for crypto-core metric (v2 schema or missing phases).")

    tot_pairs = aggregate_paired_targets(rows, "_total_handshake_mean")
    if len(tot_pairs) >= 3:
        print_paired_report(
            "Secondary Metric — Total Hybrid Handshake Latency",
            tot_pairs,
            show_table=not args.no_table,
        )
    else:
        print("\nWARNING: Insufficient paired targets for total handshake latency.")

    # Supplemental pooled session-level analysis (backward compatibility)
    print("\n" + "=" * 72)
    print(" SUPPLEMENTAL: POOLED SESSION-LEVEL TESTS (UNPAIRED; PSEUDOREPLICATED)")
    print("=" * 72)
    print(f"\nSample Sizes (mode={args.mode}):")
    print(f"  WASM (n={len(wasm_tot)}), Mean={_mean(wasm_tot):.4f} ms, StdDev={_sample_std(wasm_tot):.4f} ms")
    print(f"  Pure JS (n={len(js_tot)}), Mean={_mean(js_tot):.4f} ms, StdDev={_sample_std(js_tot):.4f} ms")

    if scipy_stats is not None:
        w_wasm, p_w_wasm = scipy_stats.shapiro(wasm_tot)
        w_js, p_w_js = scipy_stats.shapiro(js_tot)
        print("\n1. Shapiro-Wilk Normality Check:")
        print(f"  WASM:    W = {w_wasm:.4f}, p = {p_w_wasm:.4e}")
        print(f"  Pure JS: W = {w_js:.4f}, p = {p_w_js:.4e}")
    else:
        print("\n1. Shapiro-Wilk Normality Check: skipped (scipy not installed).")

    t_stat, t_pval, _ = welch_ttest(wasm_tot, js_tot)
    u_stat, u_pval = mann_whitney_u(wasm_tot, js_tot)

    print("\n2. Welch's t-test (Parametric, Unequal Variance — Unpaired):")
    print(f"  t-statistic = {t_stat:.4f}, p-value = {t_pval:.4e}")
    print(f"  Pooled mean ratio = {_mean(js_tot) / _mean(wasm_tot):.2f}x")

    print("\n3. Mann-Whitney U test (Non-parametric Rank-sum — Unpaired):")
    print(f"  U-statistic = {u_stat:.1f}, p-value = {u_pval:.4e}")

    print("\n" + "=" * 72)
    print("END OF REPORT")
    print("=" * 72)


if __name__ == "__main__":
    run_tests()
