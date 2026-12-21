/**
 * Shared benchmarking, telemetry, and statistical utilities for StarryCrypt-PQC.
 * Used by both the WASM wrapper (mlkem768-wrapper.js) and pure-JS wrapper (purejs-wrapper.js).
 */

/**
 * Detect WASM feature support by attempting to compile minimal feature-gated
 * modules.
 */
export function detectWasmFeatures() {
    const features = {
        simd: false,
        threads: false,
        bulkMemory: false,
        relaxedSimd: false,
    };

    /* SIMD — v128.const (opcode 0xFD 0x0C) */
    try {
        new WebAssembly.Module(new Uint8Array([
            0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
            0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
            0x03, 0x02, 0x01, 0x00,
            0x0a, 0x16, 0x01, 0x14, 0x00,
            0xfd, 0x0c,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x0b
        ]));
        features.simd = true;
    } catch (_) {}

    /* Threads — requires SharedArrayBuffer */
    try {
        if (typeof SharedArrayBuffer !== 'undefined') {
            new WebAssembly.Module(new Uint8Array([
                0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
                0x05, 0x04, 0x01, 0x03, 0x01, 0x01
            ]));
            features.threads = true;
        }
    } catch (_) {}

    /* Bulk Memory — memory.copy (opcode 0xFC 0x0A) */
    try {
        new WebAssembly.Module(new Uint8Array([
            0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
            0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
            0x03, 0x02, 0x01, 0x00,
            0x05, 0x03, 0x01, 0x00, 0x01,
            0x0a, 0x0e, 0x01, 0x0c, 0x00,
            0x41, 0x00, 0x41, 0x00, 0x41, 0x00,
            0xfc, 0x0a, 0x00, 0x00,
            0x0b
        ]));
        features.bulkMemory = true;
    } catch (_) {}

    /* Relaxed SIMD — i32x4.relaxed_trunc_f32x4_s (opcode 0xFD 0x80 0x02) */
    try {
        new WebAssembly.Module(new Uint8Array([
            0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
            0x01, 0x06, 0x01, 0x60, 0x01, 0x7b, 0x01, 0x7b,
            0x03, 0x02, 0x01, 0x00,
            0x0a, 0x09, 0x01, 0x07, 0x00,
            0x20, 0x00,
            0xfd, 0x80, 0x02,
            0x0b
        ]));
        features.relaxedSimd = true;
    } catch (_) {}

    return features;
}

/**
 * Measure the effective tick granularity of performance.now().
 * Includes a time-bounded fallback for 1 ms clamped browsers and a hard
 * iteration cap so a frozen timer cannot hang.
 */
export function measureTimerPrecision(perf = performance) {
    const TARGET_TRANSITIONS = 20;
    const MIN_FALLBACK_TRANSITIONS = 3;
    const MAX_SPIN_MS = 10;
    const MAX_GUARD = 5000000;
    const deltas = [];
    const tStart = perf.now();
    let prev = tStart;

    for (
        let guard = 0;
        guard < MAX_GUARD &&
        deltas.length < TARGET_TRANSITIONS &&
        (guard < 100000 || (deltas.length < MIN_FALLBACK_TRANSITIONS && perf.now() - tStart <= MAX_SPIN_MS));
        guard++
    ) {
        const now = perf.now();
        if (now !== prev) {
            deltas.push(now - prev);
            prev = now;
        }
    }

    if (deltas.length === 0) return null;

    deltas.sort((a, b) => a - b);
    const mid = Math.floor(deltas.length / 2);
    const precision = deltas.length % 2
        ? deltas[mid]
        : (deltas[mid - 1] + deltas[mid]) / 2;

    return +precision.toFixed(4);
}

/**
 * Compute a device-specific JS-MIPS score via a deterministic 32-bit xorshift loop.
 */
export function measureBaselineMips() {
    const ITERATIONS = 1000000;
    let x = 0x12345678;

    const t0 = performance.now();
    for (let i = 0; i < ITERATIONS; i++) {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
    }
    const t1 = performance.now();

    if (x === 0) console.log('xorshift degenerate seed');

    const elapsedMs = t1 - t0;
    if (elapsedMs <= 0) return null;

    return +((ITERATIONS / elapsedMs) / 1000).toFixed(2);
}

/**
 * Validate an ML-KEM-768 encapsulation key per FIPS 203 §7.2:
 *   1. Exact byte length of 1,184 bytes (3 * 384 packed polyvec + 32-byte seed).
 *   2. Every 12-bit coefficient in the first 1,152 bytes must satisfy coeff < 3329.
 * Throws an Error if invalid.
 */
export function validateMlkemEncapsulationKey(pk) {
    const EXPECTED_LEN = 1184;
    const POLYVEC_BYTES = 1152;
    const Q = 3329;

    if (!(pk instanceof Uint8Array) || pk.length !== EXPECTED_LEN) {
        throw new Error(`Invalid ML-KEM-768 encapsulation key length: expected ${EXPECTED_LEN}, got ${pk?.length ?? 'non-Uint8Array'}`);
    }
    for (let i = 0; i < POLYVEC_BYTES; i += 3) {
        const b0 = pk[i];
        const b1 = pk[i + 1];
        const b2 = pk[i + 2];
        const c0 = b0 | ((b1 & 0x0f) << 8);
        const c1 = (b1 >> 4) | (b2 << 4);
        if (c0 >= Q || c1 >= Q) {
            throw new Error(`Invalid ML-KEM-768 encapsulation key: coefficient >= ${Q} (FIPS 203 §7.2 modulus check failed)`);
        }
    }
}

/**
 * Look up t_{0.975, df} (95% two-sided CI critical value) with linear interpolation.
 */
export function tCritical(df) {
    const TABLE = [
        [1, 12.706], [2, 4.303], [3, 3.182], [4, 2.776], [5, 2.571],
        [6, 2.447],  [7, 2.365], [8, 2.306], [9, 2.262], [10, 2.228],
        [11, 2.201], [12, 2.179],[13, 2.160],[14, 2.145],[15, 2.131],
        [16, 2.120], [17, 2.110],[18, 2.101],[19, 2.093],[20, 2.086],
        [21, 2.080], [22, 2.074],[23, 2.069],[24, 2.064],[25, 2.060],
        [26, 2.056], [27, 2.052],[28, 2.048],[29, 2.045],[30, 2.042],
        [40, 2.021], [50, 2.009],[60, 2.000],[80, 1.990],[100, 1.984],
        [120, 1.980],[200, 1.972]
    ];
    if (df <= TABLE[0][0]) return TABLE[0][1];
    for (let i = 0; i < TABLE.length - 1; i++) {
        const [d0, t0] = TABLE[i];
        const [d1, t1] = TABLE[i + 1];
        if (df === d0) return t0;
        if (df === d1) return t1;
        if (df > d0 && df < d1) {
            return t0 + (t1 - t0) * (df - d0) / (d1 - d0);
        }
    }
    return 1.960;
}

/**
 * Compute a 95% confidence interval for an array of numeric values.
 */
export function computeCI(values) {
    const n = values.length;
    if (n < 2) return { ciLo: null, ciHi: null, ciMethod: 'n/a' };

    const mean = values.reduce((a, b) => a + b, 0) / n;
    const sampleVar = values.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1);
    const sd = Math.sqrt(sampleVar);
    const se = sd / Math.sqrt(n);

    if (n >= 30) {
        const t = tCritical(n - 1);
        return {
            ciLo: +(mean - t * se).toFixed(3),
            ciHi: +(mean + t * se).toFixed(3),
            ciMethod: 't-interval'
        };
    }

    const BOOTS = 1000;
    const bootMeans = new Array(BOOTS);
    for (let b = 0; b < BOOTS; b++) {
        let sum = 0;
        for (let i = 0; i < n; i++) sum += values[Math.floor(Math.random() * n)];
        bootMeans[b] = sum / n;
    }
    bootMeans.sort((a, b) => a - b);
    return {
        ciLo: +bootMeans[Math.floor(0.025 * BOOTS)].toFixed(3),
        ciHi: +bootMeans[Math.floor(0.975 * BOOTS)].toFixed(3),
        ciMethod: 'bootstrap'
    };
}

/**
 * Time-based warm-up per §IV.A: runs until >= 200 ms AND CV < 5% over last 10
 * iterations, with a 10-iteration floor and 500 ms hard cap.
 */
export async function timeBasedWarmup(runHandshakeFn) {
    const MIN_ITERS    = 10;
    const MIN_BUDGET   = 200;
    const MAX_BUDGET   = 500;
    const CV_THRESHOLD = 0.05;

    const tWarmStart = performance.now();
    const recentTotals = [];
    let iters = 0;

    while (true) {
        const elapsed = performance.now() - tWarmStart;
        if (elapsed >= MAX_BUDGET) break;

        await runHandshakeFn();
        iters++;

        recentTotals.push(performance.now() - tWarmStart - elapsed);
        if (recentTotals.length > 10) recentTotals.shift();

        if (iters >= MIN_ITERS && elapsed >= MIN_BUDGET) {
            if (recentTotals.length >= 10) {
                const mean = recentTotals.reduce((a, b) => a + b, 0) / recentTotals.length;
                if (mean > 0) {
                    const variance = recentTotals.reduce((s, x) => s + (x - mean) ** 2, 0) / recentTotals.length;
                    const cv = Math.sqrt(variance) / mean;
                    if (cv < CV_THRESHOLD) break;
                }
            } else {
                break;
            }
        }
    }

    return { iters, durationMs: +(performance.now() - tWarmStart).toFixed(1) };
}

/**
 * Track whether the browser tab remains visible throughout a benchmark run.
 * Catches mid-run tab switches that would throttle timers to ~1 Hz.
 */
export function trackTabVisibility() {
    let stayedVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
    const onVisibilityChange = () => {
        if (document.visibilityState !== 'visible') {
            stayedVisible = false;
        }
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return {
        isVisible() {
            return stayedVisible && (typeof document === 'undefined' || document.visibilityState === 'visible');
        },
        stop() {
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
                document.removeEventListener('visibilitychange', onVisibilityChange);
            }
        }
    };
}

/**
 * Aggregate per-iteration timing objects into distributional statistics.
 */
export function summarizeTimingResults(results) {
    const field  = key => results.map(r => r.timing[key]);
    const mean   = arr => arr.reduce((a, b) => a + b, 0) / arr.length;
    const median = arr => {
        const s = [...arr].sort((a, b) => a - b);
        const m = Math.floor(s.length / 2);
        return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    };
    const stdDev = arr => {
        if (arr.length < 2) return 0;
        const m = mean(arr);
        return Math.sqrt(arr.map(x => (x - m) ** 2).reduce((a, b) => a + b, 0) / (arr.length - 1));
    };
    const percentile = (arr, p) => {
        const s = [...arr].sort((a, b) => a - b);
        const k = (s.length - 1) * (p / 100);
        const f = Math.floor(k);
        const c = Math.ceil(k);
        return f === c ? s[f] : s[f] + (s[c] - s[f]) * (k - f);
    };

    const timingKeys = Object.keys(results[0].timing);
    return Object.fromEntries(
        timingKeys.map(k => {
            const vals = field(k);
            const ci = computeCI(vals);
            return [k, {
                mean:      +mean(vals).toFixed(3),
                stdDev:    +stdDev(vals).toFixed(3),
                median:    +median(vals).toFixed(3),
                p5:        +percentile(vals, 5).toFixed(3),
                p95:       +percentile(vals, 95).toFixed(3),
                p99:       +percentile(vals, 99).toFixed(3),
                min:       +Math.min(...vals).toFixed(3),
                max:       +Math.max(...vals).toFixed(3),
                ciLo:      ci.ciLo,
                ciHi:      ci.ciHi,
                ciMethod:  ci.ciMethod,
            }];
        })
    );
}

/**
 * Compute sustained-load thermal drift statistics from iteration samples.
 */
export function computeSustainedStats(iterations) {
    if (!iterations.length) {
        return {
            meanLatencyMs: 0,
            p10LatencyMs: 0,
            p90LatencyMs: 0,
            thermalSlopeMsPerSec: 0,
            latencyDriftPercent: 0,
            interpretation: 'No iterations recorded.'
        };
    }

    const latencies = iterations.map(it => it.totalHandshakeMs);
    const meanLatency = latencies.reduce((a, b) => a + b, 0) / latencies.length;
    const sorted = [...latencies].sort((a, b) => a - b);
    const pct = p => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
    const p10 = pct(10);
    const p90 = pct(90);

    const n = iterations.length;
    const sumX = iterations.reduce((s, it) => s + it.elapsedMs, 0);
    const sumY = iterations.reduce((s, it) => s + it.totalHandshakeMs, 0);
    const sumXY = iterations.reduce((s, it) => s + it.elapsedMs * it.totalHandshakeMs, 0);
    const sumX2 = iterations.reduce((s, it) => s + it.elapsedMs * it.elapsedMs, 0);
    const denom = n * sumX2 - sumX * sumX;
    const slope = denom !== 0 ? (n * sumXY - sumX * sumY) / denom : 0;
    const thermalSlopeMsPerSec = +(slope * 1000).toFixed(3);
    const latencyDriftPercent = meanLatency > 0 ? +((p90 - p10) / meanLatency * 100).toFixed(2) : 0;

    return {
        meanLatencyMs: +meanLatency.toFixed(3),
        p10LatencyMs: +p10.toFixed(3),
        p90LatencyMs: +p90.toFixed(3),
        thermalSlopeMsPerSec,
        latencyDriftPercent,
        interpretation: thermalSlopeMsPerSec > 0.1
            ? `Performance degrading: +${thermalSlopeMsPerSec} ms/s slope suggests thermal throttling or GC pressure.`
            : `Performance stable: ${Math.abs(thermalSlopeMsPerSec).toFixed(3)} ms/s slope indicates no significant thermal drift.`
    };
}

/**
 * Runtime SIMD throughput probe comparing vectorized vs. scalar execution.
 */
export async function simdThroughputProbe() {
    try {
        const simdWasm = new Uint8Array([
            0x0, 0x61, 0x73, 0x6d, 0x1, 0x0, 0x0, 0x0, 0x1, 0x6, 0x1, 0x60, 0x1, 0x7f, 0x1, 0x7f, 0x3, 0x3, 0x2, 0x0,
            0x0, 0x7, 0x1b, 0x2, 0xb, 0x73, 0x63, 0x61, 0x6c, 0x61, 0x72, 0x5f, 0x6c, 0x6f, 0x6f, 0x70, 0x0, 0x0, 0x9,
            0x73, 0x69, 0x6d, 0x64, 0x5f, 0x6c, 0x6f, 0x6f, 0x70, 0x0, 0x1, 0xa, 0x84, 0x1, 0x2, 0x2b, 0x1, 0x2, 0x7f,
            0x41, 0x0, 0x21, 0x1, 0x41, 0x0, 0x21, 0x2, 0x2, 0x40, 0x3, 0x40, 0x20, 0x1, 0x20, 0x0, 0x4e, 0xd, 0x1,
            0x20, 0x2, 0x41, 0x1, 0x6a, 0x21, 0x2, 0x20, 0x1, 0x41, 0x1, 0x6a, 0x21, 0x1, 0xc, 0x0, 0xb, 0xb, 0x20,
            0x2, 0xb, 0x56, 0x2, 0x1, 0x7f, 0x2, 0x7b, 0x41, 0x0, 0x21, 0x1, 0xfd, 0xc, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0,
            0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x0, 0x21, 0x2, 0xfd, 0xc, 0x1, 0x0, 0x0, 0x0, 0x1, 0x0, 0x0,
            0x0, 0x1, 0x0, 0x0, 0x0, 0x1, 0x0, 0x0, 0x0, 0x21, 0x3, 0x2, 0x40, 0x3, 0x40, 0x20, 0x1, 0x20, 0x0, 0x4e,
            0xd, 0x1, 0x20, 0x2, 0x20, 0x3, 0xfd, 0xae, 0x1, 0x21, 0x2, 0x20, 0x1, 0x41, 0x1, 0x6a, 0x21, 0x1, 0xc, 0x0,
            0xb, 0xb, 0x20, 0x2, 0xfd, 0x1b, 0x0, 0xb
        ]);

        const module = await WebAssembly.instantiate(simdWasm);
        const { scalar_loop, simd_loop } = module.instance.exports;

        for (let i = 0; i < 100; i++) {
            scalar_loop(100);
            simd_loop(100);
        }

        // Adaptively scale iterations so both scalar and SIMD timings exceed
        // 20 ms, avoiding 0 ms quantization on 1 ms-clamped browser timers.
        const MIN_SAMPLE_MS = 20;
        const MAX_ITERS = 25600000;
        let iters = 100000;
        while (iters < MAX_ITERS) {
            const t0 = performance.now();
            simd_loop(iters);
            const dt = performance.now() - t0;
            if (dt >= MIN_SAMPLE_MS) break;
            iters = Math.min(MAX_ITERS, iters * 4);
        }

        const TRIALS = 5;
        const scalarSamples = [];
        const simdSamples = [];
        for (let t = 0; t < TRIALS; t++) {
            const scalarStart = performance.now();
            scalar_loop(iters * 4);
            scalarSamples.push(performance.now() - scalarStart);

            const simdStart = performance.now();
            simd_loop(iters);
            simdSamples.push(performance.now() - simdStart);
        }

        scalarSamples.sort((a, b) => a - b);
        simdSamples.sort((a, b) => a - b);
        const mid = Math.floor(TRIALS / 2);
        const scalarTimingMs = scalarSamples[mid];
        const simdTimingMs = simdSamples[mid];

        if (simdTimingMs <= 0 || scalarTimingMs <= 0) {
            return {
                simdSpeedupRatio: 1.0,
                simdVerified: 'inconclusive',
                simdTimingMs: +simdTimingMs.toFixed(3),
                scalarTimingMs: +scalarTimingMs.toFixed(3)
            };
        }

        const simdSpeedupRatio = scalarTimingMs / simdTimingMs;

        return {
            simdSpeedupRatio: +simdSpeedupRatio.toFixed(2),
            simdVerified: simdSpeedupRatio > 1.5 ? 'confirmed' : (simdSpeedupRatio >= 0.8 ? 'false_positive' : 'inconclusive'),
            simdTimingMs: +simdTimingMs.toFixed(3),
            scalarTimingMs: +scalarTimingMs.toFixed(3)
        };
    } catch (err) {
        console.warn('SIMD throughput probe failed:', err);
        return {
            simdSpeedupRatio: 1.0,
            simdVerified: 'inconclusive',
            simdTimingMs: 0,
            scalarTimingMs: 0
        };
    }
}
