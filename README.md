# StarryCrypt-PQC

Open-source hybrid **FIPS 203 ML-KEM-768 + X25519** implementation, 12-phase browser benchmarking harness, verification tests, telemetry dataset, and LaTeX manuscript for the study:

> **StarryCrypt-PQC: Decomposed Performance Analysis of ML-KEM-768 in Browser Runtimes — Methodology, Pitfalls, and Empirical Findings with FIPS 203 Conformance Verification**

> **Disclaimer:** This is **research code** for evaluation and benchmarking. It is **not intended for production deployment** without independent security review, TVLA-grade side-channel testing, and protocol-level integration.

---

## Quick Start

```bash
git clone https://github.com/Samin-yasar/starrycrypt-pqc.git
cd starrycrypt-pqc
```

### 1. Run automated validity & NIST ACVP FIPS 203 KAT tests

```bash
npm install
npm test
```

### 2. Reproduce statistical analysis & figures (v3)

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

python3 analysis/statistical_tests.py
python3 analysis/generate_figures.py
```

Both scripts automatically select the latest dated `v3` / `clean` CSV in `performance_data/` (`starrycrypt_telemetry_2026-12-21-v3-clean.csv`). You can override with `--file`, `--since`, and `--mode` (`warm`, `cold`, `sustained`, or `all`).

### 3. Rebuild WebAssembly artifacts (optional, requires Emscripten)

```bash
make clean && make all
```

The committed `dist/mlkem768.wasm` binary is compiled **without** `-msimd128`. SHA-256 of the evaluated v3 binary:

```text
473ead97273ea765359a2fbfb7848217a6305311859968a38de67708dc024880  dist/mlkem768.wasm
```

---

## Repository Layout

| Path | Description |
| --- | --- |
| `src/wasm/` | PQClean-derived ML-KEM-768 C sources with FIPS 203 §7.2/§7.3 checks, RNG error handling, and `volatile` zeroization |
| `src/js/` | Shared benchmark utilities, WASM wrapper, pure-JS (`@noble/post-quantum`) wrapper, and telemetry client |
| `dist/` | Compiled `mlkem768.js` and `mlkem768.wasm` artifacts |
| `run/` | Browser benchmark runners (`index.html` for WASM, `pure-js.html` for Pure JS) |
| `analysis/` | Python statistical testing, data fetching, and IEEE figure generation scripts |
| `performance_data/` | Telemetry CSV datasets (canonical v3 clean export + historical v2 snapshot) |
| `paper/` | Canonical LaTeX source (`main.tex`), bibliography (`references.bib`), figures, and compiled `main.pdf` |
| `tests/` | ES module validity, wrapper parity, timer/stat invariants, and official NIST ACVP FIPS 203 KAT tests |
| `docs/` | `API_REFERENCE.md`, `ARCHITECTURE.md`, and `RESEARCH_STANDARDS.md` |
| `verification_report.md` | Historical v2 data integrity audit |

---

## Key Results (v3 Controlled BrowserStack Cohort)

From `performance_data/starrycrypt_telemetry_2026-12-21-v3-clean.csv` (**N = 193** sessions across 15 OS/browser/device targets; **193/193** passing `aead_match = true`; **100/100** WASM sessions passing the runtime SIMD throughput probe):

### Warm-State Primary Metric: Decomposed Crypto Core (ML-KEM-768)

| Operation | WASM Mean (ms) | Pure JS Mean (ms) | Speedup |
| --- | ---: | ---: | ---: |
| `mlkemKeyGenMs` | 0.0649 | 0.5864 | 9.04× |
| `mlkemEncapsMs` | 0.0719 | 0.6951 | 9.67× |
| `mlkemDecapsMs` | 0.0763 | 0.8532 | 11.18× |
| **Crypto Core Total** | **0.2131** | **2.1347** | **10.02×** |

### Warm-State Secondary Deployment Metric: End-to-End Handshake

| Implementation | Sessions (`n`) | Mean (ms) | Median (ms) | Std Dev (ms) |
| --- | ---: | ---: | ---: | ---: |
| WASM (PQClean hardened) | 58 | 0.8823 | 0.6320 | 0.6095 |
| Pure JS (`@noble/post-quantum` 0.6.1) | 47 | 2.8509 | 2.2090 | 1.5558 |

- The 10 in-handshake sub-phases account for **96.5%** (WASM) and **99.0%** (Pure JS) of total warm handshake latency.
- Single-peer TLS 1.3-style KEX splits: **0.4487 ms** client / **0.3372 ms** server (WASM) vs. **1.7914 ms** / **0.9626 ms** (Pure JS).
- Welch's *t*-test: `t = -8.1810, p = 3.26e-11`; Mann–Whitney *U*: `U = 199.0, p = 6.48e-14`.
- **Cold-start mode** (reported separately): WASM instantiation averages **241.99 ms** (`n = 42`), followed by a **4.74 ms** first-call handshake vs. **30.08 ms** for cold Pure JS (`n = 46`).

*(Historical v2 data, `starrycrypt_telemetry_2026-05-05.csv`, `N = 462`, is retained for auditability and referenced in the paper strictly as historical context / Bangladesh regional field case study.)*

---

## FIPS 203 & Hybrid Key Exchange Summary

- **Hash domain separation:** FIPS 202 suffixes (`0x06` for SHA-3, `0x1F` for SHAKE).
- **Dimension parameter concatenation:** 33-byte hash input (`seed || k`) in key generation.
- **Input validation (§7.2 & §7.3):** Both `src/wasm/benchmark_api.c` and `src/js/mlkem768-wrapper.js` enforce encapsulation-key modulus checks (`coeff < 3329`) and constant-time decapsulation-key hash checks (`SHA3-256(dk[1152..2335]) == dk[2336..2367]`).
- **RNG & zeroization hardening:** `src/wasm/kem.c` checks `randombytes()` return codes and uses a `volatile`-backed `secure_zeroize()` helper on stack entropy buffers.
- **Hybrid combiner (`draft-ietf-tls-ecdhe-mlkem-04 §4.3`):**

```text
SS_final = HKDF-SHA-256(
    IKM  = SS_mlkem || SS_x25519,   // ML-KEM first, per draft §4.3
    salt = "" (empty),              // RFC 5869 §3.1
    info = ctx,                     // MUST be globally unique per application
    L    = 32 bytes
)
```

- **X25519 validation:** All-zero shared secrets are rejected per RFC 8446 §4.2.8.
- **Production note:** Upstream PQClean `ml-kem-768/clean` is winding down active maintenance; for production WASM deployments, evaluate [`mlkem-native`](https://github.com/pq-code-package/mlkem-native).

---

## Security Constraints in Browser Runtimes

- **Memory zeroization is best-effort only:** JIT optimizers can ignore C-level `volatile`, engine-internal buffer copies are inaccessible to JavaScript, and WASM linear memory is readable from same-origin scripts (e.g., via XSS). Use only for ephemeral key exchange, never long-lived secrets in browser storage.
- **HKDF `info` uniqueness:** With a zero-length salt, cross-application key separation depends entirely on supplying a unique `info` string per application context.
- **Timer precision & GC:** Browsers may clamp `performance.now()` to 100 µs–1 ms; `timer_precision_ms` is recorded alongside each session.
- **No formal side-channel audit:** KAT conformance verifies algorithmic correctness only, not constant-time resistance.

---

## Dataset Files

| File | Cohort | Rows | Notes |
| --- | --- | ---: | --- |
| `performance_data/starrycrypt_telemetry_2026-12-21-v3-clean.csv` | **v3 (canonical)** | 193 | Recompiled WASM, 51 cols incl. `client_handshake_mean`, `server_handshake_mean`, `key_exchange_only_mean`, `aead_match` |
| `performance_data/starrycrypt_telemetry_2026-12-21.csv` | Mixed (legacy export) | 434 | Contains both pre- and post-recompile runs; retained for traceability |
| `performance_data/starrycrypt_telemetry_2026-05-05.csv` | v2 (historical) | 462 | Earlier dataset audited in `verification_report.md` |

---

## Citation

If you use this code, dataset, or paper in your research, please cite:

```bibtex
@software{yasar2026starrycrypt,
  author       = {Yasar, Samin},
  title        = {{StarryCrypt-PQC}: Web-Based {ML-KEM-768} Implementation
                  and Telemetry Dataset},
  month        = dec,
  year         = {2026},
  publisher    = {Zenodo},
  doi          = {10.5281/zenodo.20111815},
  url          = {https://doi.org/10.5281/zenodo.20111815}
}

@misc{yasar2026pqcweb,
  author       = {Yasar, Samin},
  title        = {StarryCrypt-PQC: Decomposed Performance Analysis of {ML-KEM-768}
                  in Browser Runtimes --- Methodology, Pitfalls, and Empirical
                  Findings with {FIPS} 203 Conformance Verification},
  year         = {2026},
  howpublished = {SSRN Preprint},
  doi          = {10.2139/ssrn.6744539},
  url          = {https://ssrn.com/abstract=6744539}
}
```

---

## License

- **Code & repository:** [Apache License 2.0](LICENSE)
- **Paper (v3):** [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/) *(previous manuscript versions required explicit permission from the author)*
- **Third-party components:** PQClean ML-KEM-768 core & SHA-3/SHAKE (`CC0` / Public Domain), `randombytes.c` (MIT), [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) (MIT).

---

## Acknowledgments & Contact

- Built with [PQClean](https://github.com/PQClean/PQClean), [Emscripten](https://emscripten.org/), [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum), and [BrowserStack](https://www.browserstack.com/).
- Research inquiries: `research@samin-yasar.dev`
- Issues: [GitHub Issues](https://github.com/Samin-yasar/starrycrypt-pqc/issues)
