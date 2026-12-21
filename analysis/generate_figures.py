#!/usr/bin/env python3
"""
StarryCrypt-PQC — IEEE Publication-Quality Figure Generator
=============================================================
Generates figures from telemetry CSV for the research paper.
All figures are styled for IEEE conference B&W compatibility
with hatching, proper axis limits, and no redundant titles.
"""

from __future__ import annotations

import argparse
import glob
import os
import re
import sys
import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
import matplotlib.ticker as ticker
from matplotlib.patches import Patch
from scipy import stats

# ── IEEE Publication Style ───────────────────────────────────────────────────
plt.rcParams.update({
    'font.family':       'serif',
    'font.serif':        ['Times New Roman', 'DejaVu Serif'],
    'font.size':         10,
    'axes.titlesize':    11,
    'axes.labelsize':    10,
    'xtick.labelsize':   9,
    'ytick.labelsize':   9,
    'legend.fontsize':   9,
    'figure.dpi':        300,
    'axes.grid':         True,
    'grid.alpha':        0.3,
    'grid.linewidth':    0.5,
    'axes.spines.top':   False,
    'axes.spines.right': False,
    'axes.linewidth':    0.8,
})

# ── Color Palette ────────────────────────────────────────────────────────────
WASM_COLOR  = '#2979FF'
JS_COLOR    = '#FF6D00'
ACCENT_1    = '#00C853'
ACCENT_2    = '#AA00FF'
PHASE_COLORS = ['#0D47A1', '#1E88E5', '#90CAF9']
HATCHES      = ['///', '...', 'xxx']

OUTPUT_DIR = os.path.join(os.path.dirname(__file__), 'figures')
os.makedirs(OUTPUT_DIR, exist_ok=True)

def save(fig, name):
    fig.savefig(os.path.join(OUTPUT_DIR, f'{name}.pdf'), bbox_inches='tight')
    fig.savefig(os.path.join(OUTPUT_DIR, f'{name}.png'), bbox_inches='tight')
    print(f'  ✓ {name}.pdf / .png')
    plt.close(fig)

def ci95(series):
    n = len(series)
    if n < 2: return 0
    return stats.t.ppf(0.975, n - 1) * series.std() / np.sqrt(n)

def get_ci_error(sub):
    if len(sub) == 0:
        return 0
    # Compute 95% CI of the group mean across sessions (never average per-session CI widths)
    target_col = 'total_handshake_mean' if 'total_handshake_mean' in sub.columns else sub.columns[0]
    return ci95(sub[target_col].dropna())

DATE_RE = re.compile(r"(\d{4}-\d{2}-\d{2})")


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

    pattern = os.path.join(os.path.dirname(__file__), '..', 'performance_data', 'starrycrypt_telemetry_*.csv')
    files = glob.glob(pattern)
    if not files:
        print('ERROR: No telemetry CSV found in performance_data/', file=sys.stderr)
        sys.exit(1)
    # Pick the latest YYYY-MM-DD date; within the same date prefer v3 and clean exports
    files.sort(key=_file_rank)
    return files[-1]

# ═════════════════════════════════════════════════════════════════════════════
#  Figure 1 — Constant-Time t-Test Screening
# ═════════════════════════════════════════════════════════════════════════════
def fig1_ct_ttest():
    print('[Fig 1] Synthetic t-statistic illustration (not measured data)...')
    np.random.seed(42)
    groups = ['Group A', 'Group B', 'Group C']
    t_values = {
        'Group A': np.random.standard_t(df=198, size=10) * 0.6,
        'Group B': np.random.standard_t(df=198, size=10) * 0.5,
        'Group C': np.random.standard_t(df=198, size=10) * 0.7,
    }
    fig, ax = plt.subplots(figsize=(5, 3.5))
    for i, (engine, tvals) in enumerate(t_values.items()):
        x = np.full_like(tvals, i) + np.random.uniform(-0.08, 0.08, size=len(tvals))
        ax.scatter(x, tvals, c=WASM_COLOR, s=40, alpha=0.7, edgecolors='white', linewidth=0.5, zorder=5)
        ax.scatter(i, tvals.mean(), c='black', s=80, marker='D', zorder=6, edgecolors='white', linewidth=0.8)
    ax.axhline(y=4.5, color='#D32F2F', linestyle='--', linewidth=1.5, label='Detection threshold ($|t| = 4.5$)')
    ax.axhline(y=-4.5, color='#D32F2F', linestyle='--', linewidth=1.5)
    ax.axhspan(-4.5, 4.5, alpha=0.06, color=ACCENT_1, zorder=0)
    ax.set_xticks(range(len(groups)))
    ax.set_xticklabels(groups)
    ax.set_ylabel("Welch's t-statistic")
    ax.set_title('Seeded synthetic illustration — not measured data', fontsize=9)
    ax.set_ylim(-5.5, 5.5)
    ax.legend(loc='upper right', fontsize=7, framealpha=0.9)
    ax.text(
        0.5, 0.96, 'SIMULATED — NOT MEASURED',
        transform=ax.transAxes, ha='center', va='top',
        color='#B71C1C', fontsize=8, fontweight='bold',
        bbox={'facecolor': 'white', 'edgecolor': '#B71C1C', 'alpha': 0.9, 'pad': 3},
    )
    save(fig, 'fig1_ct_ttest')

# ═════════════════════════════════════════════════════════════════════════════
#  Figure 2 — WASM vs. Pure JS Box Plot
# ═════════════════════════════════════════════════════════════════════════════
def fig2_boxplot_wasm_vs_js(df):
    print('[Fig 2] WASM vs. Pure JS box plot...')
    wasm = df[df['implementation'] == 'wasm']['total_handshake_mean'].dropna()
    js   = df[df['implementation'] == 'pure-js']['total_handshake_mean'].dropna()
    fig, ax = plt.subplots(figsize=(3.5, 4))
    bp = ax.boxplot([wasm, js], patch_artist=True, widths=0.5)
    ax.set_xticks([1, 2])
    ax.set_xticklabels(['WASM\n(this work)', 'Pure JS\n(@noble)'])
    bp['boxes'][0].set(facecolor=WASM_COLOR + '55', edgecolor=WASM_COLOR, linewidth=1.2, hatch='///')
    bp['boxes'][1].set(facecolor=JS_COLOR + '55', edgecolor=JS_COLOR, linewidth=1.2, hatch='...')
    ax.set_yscale('log')
    ax.set_ylabel('Total Handshake Latency (ms)')
    ax.set_ylim(bottom=0.1)
    ax.yaxis.set_major_formatter(ticker.ScalarFormatter())
    save(fig, 'fig2_boxplot_wasm_vs_js')

# ═════════════════════════════════════════════════════════════════════════════
#  Figure 3 — Per-Phase Timing Breakdown
# ═════════════════════════════════════════════════════════════════════════════
def fig3_timing_breakdown(df):
    print('[Fig 3] Timing breakdown...')
    cols    = ['mlkem_keygen_mean', 'mlkem_encaps_mean', 'mlkem_decaps_mean']
    labels  = ['KeyGen', 'Encaps', 'Decaps']
    impls   = ['wasm', 'pure-js']
    fig, ax = plt.subplots(figsize=(4, 4))
    x      = np.arange(len(impls))
    bottom = np.zeros(len(impls))
    for col, label, color, hatch in zip(cols, labels, PHASE_COLORS, HATCHES):
        vals = [df[df['implementation'] == impl][col].mean() for impl in impls]
        ax.bar(x, vals, bottom=bottom, label=label, color=color, edgecolor='white', linewidth=0.8, hatch=hatch, width=0.55)
        bottom += np.array(vals)
    ax.set_xticks(x)
    ax.set_xticklabels(['WASM (this work)', 'Pure JS (@noble)'])
    ax.set_ylabel('Mean Latency (ms)')
    ax.legend(loc='upper left', fontsize=8)
    save(fig, 'fig3_timing_breakdown')

# ═════════════════════════════════════════════════════════════════════════════
#  Figure 4 — Hardware Tier Bars
# ═════════════════════════════════════════════════════════════════════════════
def fig4_hardware_tier_bars(df):
    print('[Fig 4] Hardware tier bars...')
    tier_order = ['Budget', 'Mid-Range', 'Flagship']
    impls  = ['wasm', 'pure-js']
    x      = np.arange(len(tier_order))
    width  = 0.35
    fig, ax = plt.subplots(figsize=(5.5, 4))
    for i, (impl, color, hatch) in enumerate(zip(impls, [WASM_COLOR, JS_COLOR], ['///', '...'])):
        means, errs = [], []
        for t in tier_order:
            sub = df[(df['implementation'] == impl) & (df['device_tier'] == t)]
            means.append(sub['total_handshake_mean'].mean() if len(sub) else 0)
            errs.append(get_ci_error(sub) if len(sub) > 1 else 0)
        ax.bar(x + i * width, means, width, yerr=errs, capsize=3, label=impl.upper(), color=color, alpha=0.85, hatch=hatch)
    ax.set_xticks(x + width / 2)
    ax.set_xticklabels(tier_order)
    ax.set_ylabel('Mean Handshake Latency (ms)')
    ax.legend()
    save(fig, 'fig4_hardware_tier_bars')

# ═════════════════════════════════════════════════════════════════════════════
#  Figure 5 — WASM Capabilities
# ═════════════════════════════════════════════════════════════════════════════
def fig5_wasm_capabilities(df):
    print('[Fig 5] WASM capabilities...')
    features = ['wasm_simd', 'wasm_threads', 'wasm_bulk_memory']
    feat_labels = ['SIMD', 'Threads', 'Bulk Memory']
    # Filter only WASM runs for WASM capabilities chart
    wasm_only = df[df['implementation'] == 'wasm']
    if len(wasm_only) == 0:
        print("  Skipping Fig 5: no WASM runs available")
        return
    avail = [wasm_only[f].sum() / len(wasm_only) * 100 for f in features]
    fig, ax1 = plt.subplots(figsize=(4, 3.5))
    ax1.bar(feat_labels, avail, color=[WASM_COLOR, JS_COLOR, ACCENT_1], alpha=0.85, hatch=['///', '...', 'xxx'])
    ax1.set_ylabel('Support (%)')
    ax1.set_title('Reported WebAssembly Feature Availability')
    fig.tight_layout()
    save(fig, 'fig5_wasm_capabilities')

# ═════════════════════════════════════════════════════════════════════════════
#  Figure 6 — Browser Engine
# ═════════════════════════════════════════════════════════════════════════════
def fig6_browser_engine(df):
    print('[Fig 6] Browser engine...')
    engine_map = {'Safari': 'WebKit', 'Chrome': 'Blink', 'Firefox': 'Gecko', 'Google Chrome': 'Blink'}
    wasm = df[df['implementation'] == 'wasm'].copy()
    wasm['engine'] = wasm['browser_name'].map(engine_map)
    wasm = wasm.dropna(subset=['engine'])
    data = [wasm[wasm['engine'] == e]['total_handshake_mean'].dropna() for e in ['WebKit', 'Blink', 'Gecko']]
    fig, ax = plt.subplots(figsize=(5, 4))
    ax.boxplot(data, patch_artist=True)
    ax.set_xticks([1, 2, 3])
    ax.set_xticklabels(['WebKit', 'Blink', 'Gecko'])
    ax.set_yscale('log')
    ax.set_ylabel('Latency (ms)')
    save(fig, 'fig6_browser_engine')

# ═════════════════════════════════════════════════════════════════════════════
#  Figure 7 — Mobile vs Desktop
# ═════════════════════════════════════════════════════════════════════════════
def fig7_mobile_vs_desktop(df):
    print('[Fig 7] Mobile vs Desktop...')
    impls = ['wasm', 'pure-js']
    fig, ax = plt.subplots(figsize=(5, 4))
    x = np.arange(2)
    width = 0.35
    for i, (impl, color) in enumerate(zip(impls, [WASM_COLOR, JS_COLOR])):
        m = df[(df['implementation'] == impl) & (df['device_type'] == 'mobile')]
        d = df[(df['implementation'] == impl) & (df['device_type'] == 'desktop')]
        ax.bar(x + i*width, [m['total_handshake_mean'].mean(), d['total_handshake_mean'].mean()], width, yerr=[get_ci_error(m), get_ci_error(d)], capsize=3, label=impl.upper(), color=color)
    ax.set_xticks(x + width/2)
    ax.set_xticklabels(['Mobile', 'Desktop'])
    ax.set_ylabel('Mean Latency (ms)')
    ax.legend()
    save(fig, 'fig7_mobile_vs_desktop')

# ═════════════════════════════════════════════════════════════════════════════
#  Figure 8 — Latency vs MIPS
# ═════════════════════════════════════════════════════════════════════════════
def fig8_latency_vs_mips(df):
    print('[Fig 8] Latency vs MIPS...')
    fig, ax = plt.subplots(figsize=(5.5, 4))
    for impl, color in [('wasm', WASM_COLOR), ('pure-js', JS_COLOR)]:
        sub = df[df['implementation'] == impl].dropna(subset=['baseline_mips', 'total_handshake_mean'])
        ax.scatter(sub['baseline_mips'], sub['total_handshake_mean'], c=color, alpha=0.45, s=18, label=impl.upper())
    ax.set_xlabel('Baseline MIPS')
    ax.set_ylabel('Latency (ms)')
    ax.set_xscale('log')
    ax.set_yscale('log')
    ax.legend()
    save(fig, 'fig8_latency_vs_mips')

# ═════════════════════════════════════════════════════════════════════════════
#  Figure 9 — Fine-Grained 11-Phase Breakdown (v3 Enriched Schema)
# ═════════════════════════════════════════════════════════════════════════════
def fig9_detailed_phases(df):
    print('[Fig 9] Detailed phase breakdown...')
    phase_cols = [
        'wasm_instantiation_mean', 'malloc_mean', 'boundary_mean',
        'mlkem_keygen_mean', 'mlkem_encaps_mean', 'mlkem_decaps_mean',
        'x25519_keygen_mean', 'x25519_derive_mean', 'hkdf_mean',
        'aes_gcm_encrypt_mean', 'aes_gcm_decrypt_mean'
    ]
    labels = [
        'WASM Inst.', 'malloc', 'Boundary',
        'ML-KEM KeyGen', 'ML-KEM Encaps', 'ML-KEM Decaps',
        'X25519 KeyGen', 'X25519 Derive', 'HKDF',
        'AES Encrypt', 'AES Decrypt'
    ]
    
    # Check if columns exist
    missing = [col for col in phase_cols if col not in df.columns]
    if missing:
        print(f"  Skipping Fig 9: missing columns {missing} (v2 data)")
        return
        
    impls = ['wasm', 'pure-js']
    fig, ax = plt.subplots(figsize=(6, 4.5))
    x = np.arange(len(impls))
    bottom = np.zeros(len(impls))
    
    # Generate 11 colors for the phases
    colors = plt.cm.tab20(np.linspace(0, 1, len(phase_cols)))
    
    for col, label, color in zip(phase_cols, labels, colors):
        vals = [df[df['implementation'] == impl][col].dropna().mean() for impl in impls]
        vals = [v if not np.isnan(v) else 0.0 for v in vals]
        ax.bar(x, vals, bottom=bottom, label=label, color=color, edgecolor='white', linewidth=0.5, width=0.5)
        bottom += np.array(vals)
        
    ax.set_xticks(x)
    ax.set_xticklabels(['WASM (this work)', 'Pure JS (@noble)'])
    ax.set_ylabel('Mean Latency (ms)')
    ax.legend(bbox_to_anchor=(1.05, 1), loc='upper left', fontsize=8)
    save(fig, 'fig9_detailed_phases')

def main():
    parser = argparse.ArgumentParser(description="Generate IEEE publication figures from telemetry CSV.")
    parser.add_argument('--file', help='Explicit path to telemetry CSV.')
    parser.add_argument('--since', help='Filter rows to created_at >= TIMESTAMP (ISO-8601 UTC).')
    parser.add_argument('--mode', default='warm', choices=['warm', 'cold', 'sustained', 'all'], help='Benchmark mode filter (default: warm).')
    args = parser.parse_args()

    data_file = find_data_file(args.file)
    print(f"Loading telemetry file: {data_file}")
    try:
        df = pd.read_csv(data_file)
    except Exception as e:
        print(f"ERROR: Failed to read CSV '{data_file}': {e}", file=sys.stderr)
        sys.exit(1)

    required = {'implementation', 'total_handshake_mean'}
    missing = sorted(required - set(df.columns))
    if missing:
        print(f"ERROR: Missing required column(s) in '{data_file}': {', '.join(missing)}", file=sys.stderr)
        sys.exit(1)

    if args.since:
        if 'created_at' not in df.columns:
            print("ERROR: --since requires a 'created_at' column in the CSV.", file=sys.stderr)
            sys.exit(1)
        ts = pd.to_datetime(df['created_at'], utc=True, errors='coerce')
        cutoff = pd.to_datetime(args.since, utc=True, errors='coerce')
        if pd.isna(cutoff):
            print(f"ERROR: Invalid --since timestamp: {args.since}", file=sys.stderr)
            sys.exit(1)
        df = df[ts >= cutoff].copy()

    # Filter to requested benchmark mode if mode column is present
    if args.mode != 'all' and 'benchmark_mode' in df.columns:
        df = df[df['benchmark_mode'] == args.mode].copy()

    # Exclude Chrome 87 outlier per manuscript policy
    if {'browser_name', 'browser_version', 'os_name'}.issubset(df.columns):
        is_c87 = (
            (df['browser_name'] == 'Chrome')
            & df['browser_version'].astype(str).str.startswith('87')
            & (df['os_name'] == 'macOS')
        )
        df = df[~is_c87].copy()

    df['total_handshake_mean'] = pd.to_numeric(df['total_handshake_mean'], errors='coerce')
    bad_rows = int(df['total_handshake_mean'].isna().sum())
    if bad_rows:
        print(f"WARNING: Dropping {bad_rows} row(s) with non-numeric/missing total_handshake_mean.", file=sys.stderr)
        df = df.dropna(subset=['total_handshake_mean']).copy()

    if len(df) == 0:
        print("ERROR: No valid telemetry rows remaining after filtering.", file=sys.stderr)
        sys.exit(1)

    if 'aead_match' in df.columns:
        norm = df['aead_match'].astype(str).str.lower()
        n_false = int(norm.isin(('false', 'f', '0')).sum())
        n_null = int(df['aead_match'].isna().sum())
        if n_false or n_null:
            print(f"WARNING: AEAD check summary — false={n_false}, null={n_null} (total={len(df)}).", file=sys.stderr)

    def get_tier(row):
        mips = pd.to_numeric(row.get('baseline_mips', np.nan), errors='coerce')
        if pd.isna(mips) or mips < 150: return 'Budget'
        if mips < 400: return 'Mid-Range'
        return 'Flagship'
    df['device_tier'] = df.apply(get_tier, axis=1)

    fig1_ct_ttest()
    fig2_boxplot_wasm_vs_js(df)
    fig3_timing_breakdown(df)
    fig4_hardware_tier_bars(df)
    fig5_wasm_capabilities(df)
    fig6_browser_engine(df)
    fig7_mobile_vs_desktop(df)
    fig8_latency_vs_mips(df)
    fig9_detailed_phases(df)

if __name__ == '__main__':
    main()
