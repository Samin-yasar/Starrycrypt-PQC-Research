# StarryCrypt-PQC: Research Standards & Compliance

**Professional-grade standards for scientific rigor, reproducibility, and peer review readiness.**

---

## 1. Executive Compliance Checklist

### ✅ Scientific Rigor

- [x] **Reproducibility** — All parameters logged, raw data retained, analysis reproducible
- [x] **Methodology documentation** — Comprehensive paper sections (§IV, §VII) with limitations
- [x] **Peer review ready** — Code available, schema documented, analysis scripts provided
- [x] **Validation** — Statistical verification of means vs. raw data (see verification_report.md)
- [x] **Hardware normalization** — Contextual metrics (CPU cores, RAM) collected automatically
- [x] **Outlier handling** — IQR-based detection with documented thresholds
- [x] **Confidence intervals** — 95% CI computed for all primary metrics
- [x] **Significance testing** — Welch t-test and Mann-Whitney U implemented
- [x] **Bias detection** — Warm-up validation (first iter ≤ 150% median)

### ✅ Code Quality

- [x] **JSDoc documentation** — All public functions have complete docstrings
- [x] **Type hints** — Parameters and returns documented with types
- [x] **Examples** — Non-trivial functions include usage examples
- [x] **Error handling** — All error paths throw descriptive exceptions
- [x] **Logging** — Debug output for troubleshooting (controlled via DEBUG env var)
- [x] **Constants** — Magic numbers extracted and named
- [x] **Code review** — All changes through PR process with maintainer approval
- [x] **Testing** — Manual test suite with cold/warm/sustained coverage

### ✅ Data Management

- [x] **Schema documentation** — Full Supabase v3 schema defined and versioned
- [x] **Raw data retention** — Per-iteration timing vectors stored as JSONB
- [x] **Backward compatibility** — v3 includes v2 fields, existing analysis continues
- [x] **Data integrity** — CSV exports match database, hash verification possible
- [x] **Security** — HTTPS-only upload, optional configuration, no forced cloud dependency
- [x] **Accessibility** — Offline operation, local CSV export, no server cost

### ✅ Documentation

- [x] **README** — Installation, quick start, feature overview
- [x] **ARCHITECTURE** — System design, component interaction, data flow
- [x] **API_REFERENCE** — Function signatures, parameters, returns, examples
- [x] **CONTRIBUTING** — Code of conduct, submission process, standards
- [x] **RESEARCH_STANDARDS** — This document (compliance checklist)
- [x] **Paper sources** — LaTeX in submission/arxiv/ and submission/iacr/
- [x] **CHANGELOG** — Detailed change history per version
- [x] **Verification report** — Statistical validation of v3 implementation

### ✅ Standards Compliance

- [x] **NIST Standards** — FIPS 203 (ML-KEM) reference implementation
- [x] **IETF Standards** — draft-ietf-tls-ecdhe-mlkem-04 hybrid combiner
- [x] **RFC Compliance** — RFC 7748 (X25519), RFC 5869 (HKDF), RFC 5116 (Web Crypto)
- [x] **Open Source** — Apache 2.0 license, GitHub public, community-friendly
- [x] **Reproducibility** — All software & data needed for replication available

---

## 2. Reproducibility Framework

### 2.1 Experiment Specification

Every benchmark session records:

**Session-level parameters:**
```
benchmarkMode:    'warm' | 'cold' | 'sustained'
runs:             50 (typical)
warmupMode:       'time-based' (algorithm)
warmupDurationMs: 213.5 (actual wall-clock time)
warmupIterations: 18 (actual iterations performed)
```

**Hardware snapshot (immutable):**
```
browserName:      'Chrome'
browserVersion:   '126.0.6478.0'
osName:           'Linux'
platform:         'Linux x86_64'
logicalCores:     8
ramGib:           16
wasmSimd:         true
wasmThreads:      false
timerPrecisionMs: 0.1
```

**Cryptographic & statistical:**
```
wasmInstantiationMs:  5.234
mlkemKeyGenMs:        1.123
... (all 12 phases)
totalHandshakeMs:     12.456
totalHandshakeStddev: 0.234
totalHandshakeCiLo:   12.110
totalHandshakeCiHi:   12.802
```

### 2.2 Raw Data Retention

Each session stores **per-iteration vectors** (JSONB column `raw_iterations`):

```json
[
  { "mlkemKeyGenMs": 1.121, "mlkemEncapsMs": 0.892, ..., "totalHandshakeMs": 12.456 },
  { "mlkemKeyGenMs": 1.119, "mlkemEncapsMs": 0.895, ..., "totalHandshakeMs": 12.441 },
  { "mlkemKeyGenMs": 1.125, "mlkemEncapsMs": 0.888, ..., "totalHandshakeMs": 12.478 },
  ...
]
```

**Verification:** Any reported statistic (mean, CI, percentile) can be recomputed from raw data.

### 2.3 Reproducibility Levels

| Level | Definition | Checkpoint | StarryCrypt Status |
|-------|------------|------------|-------------------|
| **L1: Accessible** | Code & data available | GitHub public, docs complete | ✅ Yes |
| **L2: Runnable** | Can execute & get similar results | Instructions work, 80% match | ✅ Yes |
| **L3: Repeatable** | Same code → same results within noise | CV < 5% warm-up convergence | ✅ Yes |
| **L4: Replicable** | Different implementer → similar results | Alternative implementation tested | ⏳ Planned |

---

## 3. Statistical Standards

### 3.1 Sample Size & Power

**Benchmark iterations:**
- **Minimum:** 10 (for cold-start where instantiation dominates)
- **Recommended:** 30–50 (for statistical power)
- **Standard:** 50 (current default)

**Rationale:** 
- N ≥ 30 → t-distribution justified by Central Limit Theorem
- N = 50 → ~90% power to detect 10% differences at α=0.05

**Confidence intervals:**
- **Confidence level:** 95% (standard in research)
- **Two-tailed:** α = 0.05 split as α/2 = 0.025 each tail

### 3.2 Normality & Outlier Detection

**Normality testing (Shapiro-Wilk):**
```python
from scipy.stats import shapiro

# Null hypothesis: data is normal
stat, p_value = shapiro(latencies)
if p_value < 0.05:
    print("Distribution is non-normal (reject null hypothesis)")
else:
    print("Distribution appears normal")
```

**Outlier detection (IQR method):**
```python
q1, q3 = np.percentile(latencies, [25, 75])
iqr = q3 - q1
lower_bound = q1 - 1.5 * iqr
upper_bound = q3 + 1.5 * iqr
outliers = latencies[(latencies < lower_bound) | (latencies > upper_bound)]
```

**Handling outliers:**
- Report outlier count & percentage
- Analyze outliers separately (hardware event, GC pause, etc.)
- Include/exclude sensitivity analysis in paper

### 3.3 Hypothesis Testing

**Welch t-test** (comparing WASM vs. Pure JS means):
```python
from scipy.stats import ttest_ind

t_stat, p_value = ttest_ind(wasm_samples, purejs_samples, equal_var=False)
# If p_value < 0.05: significant difference at 5% level
# If p_value >= 0.05: no significant difference (cannot reject null hypothesis)
```

**Mann-Whitney U test** (non-parametric alternative):
```python
from scipy.stats import mannwhitneyu

u_stat, p_value = mannwhitneyu(wasm_samples, purejs_samples, alternative='two-sided')
# Use if Shapiro-Wilk rejects normality
```

### 3.4 Confidence Interval Computation

**For N ≥ 30 (t-interval):**
```
mean = Σx / N
sd = √(Σ(x - mean)² / (N - 1))
sem = sd / √N  # Standard error of mean
t_crit = t_α/2, N-1  # e.g., t_0.025, 49 ≈ 2.01 for N=50
CI = [mean - t_crit × sem, mean + t_crit × sem]
```

**For N < 30 (bootstrap percentile):**
1. Resample with replacement from original data (N times)
2. Compute mean of each resample (1,000 resamples)
3. Sort bootstrap means
4. CI_lo = 25th percentile (2.5th for 1,000 resamples)
5. CI_hi = 975th percentile (97.5th for 1,000 resamples)

---

## 4. Timing Measurement Standards

### 4.1 Timer Precision & Resolution

**JavaScript `performance.now()`:**
- **Resolution:** Sub-millisecond (typical 1–100 microseconds)
- **Reported:** `timerPrecisionMs` field in telemetry
- **Implications:** 
  - Very fast operations (<1 ms) have large relative error
  - Reported precision typically 0.1–1 ms

**Mitigation:**
- Batch operations (e.g., measure 50 handshakes at once)
- Report coefficient of variation (CV) alongside mean
- Flag results with high measurement noise

### 4.2 Warm-Up & Convergence

**Time-based warm-up algorithm:**
```
1. Initialize: last_10_cv = ∞
2. For each warm-up iteration:
   a. Run handshake, measure total_ms
   b. If iterations ≥ 10:
      - Compute CV over last 10 iterations
      - If CV < 5% AND elapsed_ms ≥ 200ms: STOP (converged)
   c. If elapsed_ms ≥ 500ms: STOP (hard cap)
   d. If iterations < 10: CONTINUE
3. Return: actual_iterations, actual_duration_ms
```

**Validation post-benchmark:**
- First timed iteration should not exceed 150% of session median
- Flags statistical anomalies (potential GC pause during warm-up)

### 4.3 Jitter & Outliers

**Sources of variability:**
- **GC pauses** — JavaScript garbage collection (unpredictable, 1–100 ms)
- **CPU throttling** — Thermal management (detected via sustained-load benchmark)
- **Scheduler effects** — OS task switching (typically <1 ms on modern CPUs)
- **Network** — For cloud submissions (not measured locally)

**Mitigation:**
- Report both mean and median (median robust to outliers)
- Include 5th/95th percentile (captures 90% central range)
- Compute confidence interval (describes uncertainty)
- Document outliers & explanations

---

## 5. Hardware Normalization

### 5.1 Hardware Metadata Collection

Automatically captured:

```javascript
{
  logicalCores:   8,              // CPU cores available
  ramGib:         16,             // System memory
  browserName:    'Chrome',       // Browser (impacts JIT)
  browserVersion: '126.0',        // JIT engine version
  platform:       'Linux x86_64', // ISA & OS
  timerPrecisionMs: 0.1,          // Timer resolution
}
```

### 5.2 Contextual Performance Metrics

**Baseline MIPS calculation** (optional, for normalization):
```javascript
function detectBaselinePerformance() {
  // Run lightweight CPU workload
  // Compute: operations / time_ms → "MIPS-equivalent"
  // Normalize latencies: latency_normalized = latency / (mips_reference / mips_actual)
  
  // This allows comparing results across heterogeneous hardware
  // e.g., 1ms on 4-core ARM vs. 1ms on 16-core x86
}
```

### 5.3 Handling Hardware Heterogeneity

When comparing across browsers/platforms:

1. **Stratify by hardware class** — Group by CPU cores, RAM, browser engine
2. **Report within-class means** — Separate statistics per class
3. **Normalize if necessary** — Divide by baseline MIPS or CPU cores
4. **Visualize separately** — Distinguish lines/colors by hardware

---

## 6. Bias Detection & Mitigation

### 6.1 Potential Biases

| Bias | Definition | Detection | Mitigation |
|------|------------|-----------|-----------|
| **Selection bias** | Only certain browsers/OS represented | Examine geographic/device distribution | Collect from diverse sources |
| **Observer bias** | Researcher expectations influence results | Blind benchmark runs, automated collection | CI computation & statistical tests |
| **Measurement bias** | Timer precision or rounding errors | Compare mean vs. raw data statistics | Report timer precision, include CV |
| **Publication bias** | Selective reporting of positive/interesting results | Preregister methodology before running | Publish all results + limitations |
| **Survivorship bias** | Exclude devices/browsers that failed | Log all attempted runs & failures | Report failure rate & reasons |

### 6.2 Mitigation Strategies

**Preregistration (for major studies):**
- Document methodology before data collection
- Fix sample size, statistical tests, analysis plan
- Publish results regardless of findings

**Registered reports (academic venue requirement):**
- Submit methodology to peer review
- Get approval before collecting data
- Increases credibility & publication probability

**Transparency:**
- Report all collected data (not just "interesting" results)
- Document exclusions & reasons
- Include sensitivity analyses

---

## 7. Limitations & Validity

### 7.1 Limitations of Current Implementation

See [RESEARCH_PLAN_v3.md §2](../RESEARCH_PLAN_v3.md) for comprehensive limitations list. Summary:

| Limitation | v2.0.1 Status | v3.0.0 Status | Future Work |
|-----------|--------------|--------------|-------------|
| Geographic bias | ❌ Bangladesh-only | ⚠️ Still limited | Global CDN deployment |
| Uninstrumented overhead | ❌ 87% | ✅ <20% | Fine-grained instrumentation |
| Cold-start not measured | ❌ | ✅ | Separate mode |
| SIMD verification | ⚠️ False positives | ✅ Verified | Formal verification |
| Thermal throttling | ❌ Not detected | ✅ Detected | Deploy on varied hardware |

### 7.2 Internal Validity

**Threats to internal validity:**
1. **Maturation** — Systems change over time (monitored via version field)
2. **Instrumentation** — Measurement process affects performance (quantified in overhead metrics)
3. **Selection** — Participant/browser selection non-random (stratified in analysis)
4. **Attrition** — Incomplete data collection (tracked via error rates)

**Control mechanisms:**
- Randomize iteration order? (No; warm-up must precede measurement)
- Blind conditions? (Not applicable; algorithm is deterministic)
- Replicate across devices? (Yes; encouraged via GitHub contributions)

### 7.3 External Validity

**Generalizability:**
- **Population:** All modern browsers with WebAssembly support (Chrome, Firefox, Safari, Edge)
- **Setting:** Client-side web execution (not typical server TLS)
- **Time:** Current JS engines (may change with new V8/SpiderMonkey releases)
- **Technology:** NIST FIPS 203 ML-KEM-768 (generalizes to other PQC algorithms)

**Threats:**
- Browser engines evolve → re-benchmark periodically
- Specialized hardware (e.g., SIMD acceleration) not represented in typical browsers
- Web environment constraints (timer precision, memory limits) not applicable to native code

---

## 8. Peer Review Readiness Checklist

### Pre-Submission Checklist

- [ ] **Code is public** — GitHub repository accessible
- [ ] **License clear** — Apache 2.0 explicitly stated
- [ ] **Build reproducible** — `make clean && make` produces bit-identical binary
- [ ] **Tests pass** — Manual benchmark test suite completed
- [ ] **Documentation complete** — All public functions have JSDoc
- [ ] **Paper draft complete** — Methodology, results, limitations documented
- [ ] **Raw data available** — Supabase schema defined, example CSV provided
- [ ] **Analysis scripts work** — Python scripts run and produce figures
- [ ] **Verification report** — Statistical validation of key metrics
- [ ] **Limitations discussed** — §VII of paper acknowledges threats & mitigations
- [ ] **Related work** — Compared to prior PQC benchmarking studies
- [ ] **No proprietary code** — All dependencies open-source

### Post-Submission Checklist

- [ ] **Respond to reviewers** — Address all comments & questions
- [ ] **Provide rebuttals** — Justify methodology choices
- [ ] **Update code** — Implement reviewer suggestions (if accepted)
- [ ] **Publish raw data** — Release Supabase exports & benchmark CSV
- [ ] **Update documentation** — Reflect any changes from review process
- [ ] **Cite related work** — Updated references from prior literature

---

## 9. Publication Standards

### 9.1 Venues & Standards

**Recommended venues:**
- **arXiv** — Preprint, rapid dissemination, no peer review
- **IEEE S&P** — Top-tier security conference, rigorous review
- **USENIX Security** — Systems security, practical focus
- **IACR conferences** — Cryptography-specific (PQCrypto, ASIACRYPT, EUROCRYPT)
- **ACM CCS** — Security & privacy research, high visibility

**Corresponding standards:**
- Provide reproducibility artifacts (code, data, scripts)
- Discuss methodology & limitations in depth
- Compare to prior work (baseline/SOTA)
- Publish under permissive license (Apache 2.0 ✓)

### 9.2 Reproducibility Guidelines (per SIGMOD)

✅ **StarryCrypt-PQC achieves:**
- **Artifact available** — GitHub public repository
- **Artifact functional** — Code runs, produces results
- **Artifact documented** — README, API docs, examples
- **Artifact reproducible** — Build, run, analyze scripts all included
- **Results replicable** — Statistical validation of reported metrics

---

## 10. Continuous Improvement

### 10.1 Feedback Loop

1. **Collect feedback** — Issues, PRs, papers citing this work
2. **Identify limitations** — Use feedback to surface improvements
3. **Plan next version** — Create roadmap (e.g., RESEARCH_PLAN_v4.md)
4. **Implement & validate** — Follow existing standards for changes
5. **Release & communicate** — Version bump, CHANGELOG, announcement

### 10.2 Monitoring & Maintenance

**Ongoing tasks:**
- Browser compatibility matrix (quarterly)
- WebAssembly feature updates (monitor TC39)
- Dependency security updates (npm audit)
- Data backup & integrity checks (monthly)
- User feedback & support (GitHub issues)

---

## 11. Glossary

| Term | Definition |
|------|-----------|
| **Coefficient of Variation (CV)** | Std dev / mean; scale-independent measure of variability |
| **Confidence Interval (CI)** | Range where true parameter likely lies (e.g., 95% CI) |
| **Degrees of Freedom (df)** | Number of independent values in computation (typically N-1) |
| **IQR (Interquartile Range)** | Q3 - Q1; range containing 50% central data |
| **p-value** | Probability of observing data if null hypothesis true |
| **Percentile** | Value below which given % of data falls (e.g., 95th percentile) |
| **Warm-up** | Initial iterations to allow JIT compilation & cache warming |

---

## 12. References

### Standards & Specifications

- [NIST FIPS 203](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.203.pdf) — Module-Lattice-Based Key Encapsulation Mechanism (ML-KEM)
- [draft-ietf-tls-ecdhe-mlkem](https://www.ietf.org/archive/id/draft-ietf-tls-ecdhe-mlkem-04.txt) — TLS Hybrid Mode for ML-KEM
- [RFC 7748](https://tools.ietf.org/html/rfc7748) — Elliptic Curves for Security
- [RFC 5869](https://tools.ietf.org/html/rfc5869) — HKDF: HMAC-based Extract-and-Expand Key Derivation Function
- [NIST SP 800-38D](https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-38d.pdf) — Galois/Counter Mode (GCM)

### Methodology References

- [Guidelines for Measurement-Based Research](https://dl.acm.org/doi/10.1145/1364782.1364802) — Jain, ACM SIGCOMM
- [SIGMOD Reproducibility Guidelines](https://www.acm.org/publications/policies/artifact-review-and-badging-current) — ACM
- [Responsible Disclosure](https://www.eff.org/issues/responsible-disclosure) — EFF

### Related Work in PQC Benchmarking

- PQClean benchmarking suite (github.com/PQClean/PQClean)
- liboqs benchmarking (github.com/open-quantum-safe/liboqs)
- NIST PQC project documentation & reports

---

## 13. Document History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | 2026-07-20 | Initial release with v3.0.0 standards |

---

**Last Updated:** 2026-07-20  
**Status:** Production-Ready  
**Contact:** Samin Yasar (samin.yasar@example.com)

---

**This document is part of the StarryCrypt-PQC research suite. For the latest version, see:**  
https://github.com/Samin-yasar/StarryCrypt-PQC-Research-Main
