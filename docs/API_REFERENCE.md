# StarryCrypt-PQC: API Reference

**Complete function signatures, parameters, return types, and usage examples.**

---

## 1. WASM Wrapper (`src/js/mlkem768-wrapper.js`)

Main entry point for ML-KEM-768 benchmarking with WASM.

### 1.1 Module Lifecycle

#### `loadModule(wasmUrl)`

Initialize and load the WASM module. **Call once before any operations.**

**Signature:**
```javascript
export async function loadModule(wasmUrl = './dist/mlkem768.js')
```

**Parameters:**
- `wasmUrl` (string, optional) — URL to `mlkem768.js` Emscripten loader
  - Default: `./dist/mlkem768.js`
  - Must be same-origin (no CORS) or include CORS headers

**Returns:**
- Promise resolving to the initialized WASM module object
- Module has properties: `ccall`, `writeArrayToMemory`, `HEAPU8`, `ready`

**Throws:**
- Error if WASM cannot be loaded (network error, invalid URL)
- Error if WASM heap initialization fails (binary corruption)

**Example:**
```javascript
import { loadModule, runBenchmarkN, runColdBenchmark } from './src/js/mlkem768-wrapper.js';

// Initialize WASM
const module = await loadModule();
console.log('WASM module loaded');

// Now you can run benchmarks
const result = await runBenchmarkN(50);
```

---

#### `resetModule()`

Force reload of WASM module. **Used for cold-start benchmarking.**

**Signature:**
```javascript
export async function resetModule()
```

**Parameters:** None

**Returns:** undefined

**Side effects:**
- Sets internal `Module = null` and `moduleLoadPromise = null`
- Use `runColdBenchmark()` to reset and measure a fresh WASM instantiation
- Calling any crypto function after `resetModule()` will call `loadModule()` automatically

**Example:**
```javascript
// Benchmark 1: Warm start
const warmResult = await runBenchmarkN(50);
console.log(`Warm start mean: ${warmResult.timing.totalHandshakeMs.mean.toFixed(2)} ms`);

// Benchmark 2: Cold start
const coldResult = await runColdBenchmark();
console.log(`Cold start total: ${coldResult.coldLatencyMs.toFixed(2)} ms`);
```

---

### 1.2 Cryptographic Operations

#### `mlkemKeyGen()`

Generate ML-KEM-768 public/secret keypair.

**Signature:**
```javascript
export async function mlkemKeyGen()
```

**Parameters:** None

**Returns:** Object
```javascript
{
  pk:             Uint8Array,    // Public key (1184 bytes)
  sk:             Uint8Array,    // Secret key (2400 bytes)
  mlkemKeyGenMs:  number,        // Timing (milliseconds)
}
```

**Throws:**
- Error if WASM module not initialized

**Security Note:**
- Returned `sk` is copied from WASM heap and zeroized after use
- Never hold `sk` longer than necessary

**Example:**
```javascript
const { pk, sk, mlkemKeyGenMs } = await mlkemKeyGen();
console.log(`KeyGen took ${mlkemKeyGenMs.toFixed(3)} ms`);
console.log(`Public key size: ${pk.length} bytes`);
```

---

#### `mlkemEncaps(pk)`

Encapsulate shared secret using recipient's public key.

**Signature:**
```javascript
export async function mlkemEncaps(pk)
```

**Parameters:**
- `pk` (Uint8Array) — Recipient's public key (must be 1184 bytes)

**Returns:** Object
```javascript
{
  ciphertext:      Uint8Array,    // Encapsulated key (1088 bytes)
  sharedSecret:    Uint8Array,    // Shared secret (32 bytes)
  mlkemEncapsMs:   number,        // Timing (milliseconds)
}
```

**Throws:**
- Error if `pk.length !== 1184`
- Error if WASM module not initialized

**Example:**
```javascript
const { pk } = await mlkemKeyGen();
const { ciphertext, sharedSecret, mlkemEncapsMs } = await mlkemEncaps(pk);
console.log(`Encaps took ${mlkemEncapsMs.toFixed(3)} ms`);
console.log(`Ciphertext size: ${ciphertext.length} bytes`);
console.log(`Shared secret: ${Array.from(sharedSecret).map(b => b.toString(16).padStart(2, '0')).join('')}`);
```

---

#### `mlkemDecaps(ct, sk)`

Decapsulate shared secret using ciphertext and recipient's secret key.

**Signature:**
```javascript
export async function mlkemDecaps(ct, sk)
```

**Parameters:**
- `ct` (Uint8Array) — Ciphertext (must be 1088 bytes)
- `sk` (Uint8Array) — Recipient's secret key (must be 2400 bytes)

**Returns:** Object
```javascript
{
  sharedSecret:    Uint8Array,    // Recovered shared secret (32 bytes)
  mlkemDecapsMs:   number,        // Timing (milliseconds)
}
```

**Throws:**
- Error if `ct.length !== 1088` or `sk.length !== 2400`
- Error if WASM module not initialized

**Example:**
```javascript
const { pk, sk } = await mlkemKeyGen();
const { ciphertext, sharedSecret: ss1 } = await mlkemEncaps(pk);
const { sharedSecret: ss2, mlkemDecapsMs } = await mlkemDecaps(ciphertext, sk);

// Verify decapsulation
const match = ss1.every((v, i) => v === ss2[i]);
console.log(`Shared secrets match: ${match}`);
console.log(`Decaps took ${mlkemDecapsMs.toFixed(3)} ms`);
```

---

### 1.3 Hybrid Handshake

#### `runHandshake()`

Single hybrid ML-KEM-768 + X25519 + HKDF + AES-GCM handshake with full 12-phase timing.

**Signature:**
```javascript
export async function runHandshake()
```

**Parameters:** None

**Returns:** Object with 12 timing phases
```javascript
{
  wasmInstantiationMs:  number,    // WASM compile + instantiate (0 if already loaded)
  mallocMs:             number,    // Allocate WASM heap buffers
  mlkemKeyGenMs:        number,    // ML-KEM keypair generation
  mlkemEncapsMs:        number,    // ML-KEM encapsulation
  mlkemDecapsMs:        number,    // ML-KEM decapsulation
  boundaryMs:           number,    // WASM heap read + zeroize + free
  x25519KeyGenMs:       number,    // X25519 ephemeral key generation
  x25519DeriveMs:       number,    // X25519 shared secret derivation (both directions)
  hkdfMs:               number,    // HKDF-SHA-256 key derivation
  aesGcmEncryptMs:      number,    // AES-256-GCM encryption
  aesGcmDecryptMs:      number,    // AES-256-GCM decryption
  totalHandshakeMs:     number,    // End-to-end wall-clock latency
}
```

**Invariant:**
```
totalHandshakeMs ≈ Σ(10 in-handshake sub-phases) + inter-phase residual
coldLatencyMs    = wasmInstantiationMs + totalHandshakeMs

Typically: inter-phase residual < 20% of total in well-warmed runs
```

- `wasmInstantiationMs` is measured *outside* `totalHandshakeMs` (`tHandshakeStart..tHandshakeEnd`), as are `checkX25519Support()` and post-handshake JS zeroization (`.fill(0)`).
- The small residual between `totalHandshakeMs` and the sum of the 10 in-handshake phases comes from `crypto.getRandomValues()` (`iv` + 1024-byte `plaintext`), `keysMatch` verification, `performance.now()` call overhead, Web Crypto `Promise` scheduling, GC pauses, and `.toFixed(3)` rounding drift.
- In `purejs-wrapper.js`, `wasmInstantiationMs`, `mallocMs`, and `boundaryMs` are `0` (N/A), while `x25519*`, `hkdfMs`, and `aesGcm*` use the same `crypto.subtle` paths as the WASM wrapper.

**Example:**
```javascript
const result = await runHandshake();
const timing = result.timing;
console.log(`Total handshake: ${timing.totalHandshakeMs.toFixed(2)} ms`);
console.log(`Phase breakdown:`);
console.log(`  Lattice:  ${(timing.mlkemKeyGenMs + timing.mlkemEncapsMs + timing.mlkemDecapsMs).toFixed(2)} ms`);
console.log(`  WASM:     ${(timing.wasmInstantiationMs + timing.boundaryMs).toFixed(2)} ms`);
console.log(`  EC:       ${(timing.x25519KeyGenMs + timing.x25519DeriveMs).toFixed(2)} ms`);
console.log(`  KDF/AEAD: ${(timing.hkdfMs + timing.aesGcmEncryptMs + timing.aesGcmDecryptMs).toFixed(2)} ms`);
```

---

### 1.4 Benchmarking

#### `runBenchmarkN(n)`

Run an N-iteration warm benchmark with statistical aggregation and confidence intervals.

**Signature:**
```javascript
export async function runBenchmarkN(n = 50)
```

**Parameters:**
- `n` (number, optional) — Number of iterations to benchmark
  - Default: `50`
  - Recommended: `30` (minimum for t-interval CI) or `50` (standard)
  - Minimum: `1`

**Returns:** Warm benchmark result. Phase timing statistics are nested under `timing`.
```javascript
{
  benchmarkMode: 'warm',
  hardware: { /* browser, platform, and capability metadata */ },
  runs: number,
  warmupMode: 'time-based',
  warmupIterations: number,
  warmupDurationMs: number,
  keysMatch: boolean,
  timing: {
    totalHandshakeMs: {
      mean: number,
      stdDev: number,
      median: number,
      p5: number,
      p95: number,
      p99: number,
      min: number,
      max: number,
      ciLo: number,
      ciHi: number,
      ciMethod: string
    }
    // Same statistics are returned for each measured phase.
  },
  iterations: [ /* raw per-iteration phase timing objects */ ],
  sizes: { /* key, ciphertext, and shared-secret sizes */ }
}
```

**Warm-Up Algorithm:**
- Runs for at least 200ms and 10 iterations, then stops when the coefficient of variation is below 5%.
- Stops after 500ms even if the convergence threshold is not reached.

**Throws:**
- Error if `n < 1`

**Example — Warm Start:**
```javascript
const result = await runBenchmarkN(50);
console.log(`Warm-start results (${result.runs} iterations):`);
const total = result.timing.totalHandshakeMs;
console.log(`  Mean:    ${total.mean.toFixed(3)} ms`);
console.log(`  Std dev: ${total.stdDev.toFixed(3)} ms`);
console.log(`  95% CI:  [${total.ciLo.toFixed(3)}, ${total.ciHi.toFixed(3)}] ms`);
console.log(`  Median:  ${total.median.toFixed(3)} ms`);
```

**Example — Cold Start:**
```javascript
const result = await runColdBenchmark();
console.log(`Cold-start latency: ${result.coldLatencyMs.toFixed(3)} ms`);
console.log(`  (includes WASM instantiation: ${result.timing.wasmInstantiationMs.toFixed(3)} ms)`);
```

Use `runSustainedBenchmark(durationMs)` for sustained-load measurements. Load the WASM module first; the function returns iteration and latency statistics for the requested duration.

**Example — Compare Warm and Cold Results:**
```javascript
const warm = await runBenchmarkN(50);
const cold = await runColdBenchmark();
console.log(`Warm mean: ${warm.timing.totalHandshakeMs.mean.toFixed(2)} ms`);
console.log(`Cold start: ${cold.coldLatencyMs.toFixed(2)} ms`);
```

---

## 2. Pure JavaScript Wrapper (`src/js/purejs-wrapper.js`)

Baseline implementation using `@noble/post-quantum` library. **Identical API to WASM wrapper.**

### Differences from WASM Wrapper

| Aspect | WASM | Pure JS |
|--------|------|---------|
| `wasmInstantiationMs` | >0 (cold mode) | 0 (always) |
| `mallocMs` | >0 (measured) | 0 (no heap) |
| `boundaryMs` | >0 (measured) | 0 (no boundaries) |
| Performance | 1–2 ms/handshake | 10–100 ms/handshake |
| Use case | Production benchmarking | Algorithm-only comparison |

### Same API

All functions have identical signatures to WASM wrapper:

```javascript
export async function loadModule() { ... }
export async function runBenchmarkN(n = 50) { ... }
export async function mlkemKeyGen() { ... }
export async function mlkemEncaps(pk) { ... }
export async function mlkemDecaps(ct, sk) { ... }
```

**Example — Comparing WASM vs. Pure JS:**
```javascript
import * as wasm from './src/js/mlkem768-wrapper.js';
import * as purejs from './src/js/purejs-wrapper.js';

await wasm.loadModule();

const wasmResult = await wasm.runBenchmarkN(30);
const pureJsResult = await purejs.runBenchmarkN(30);

const speedup = pureJsResult.timing.totalHandshakeMs.mean / wasmResult.timing.totalHandshakeMs.mean;
console.log(`WASM is ${speedup.toFixed(1)}x faster than pure JS`);
```

---

## 3. Telemetry Collector (`src/js/telemetry.js`)

Data collection, statistics, and optional cloud upload.

### 3.1 Hardware Detection

#### `detectHardware()`

Collect browser, OS, and CPU metadata.

**Signature:**
```javascript
export async function detectHardware()
```

**Returns:** Object
```javascript
{
  browserName:        string,      // 'Chrome', 'Firefox', 'Safari', etc.
  browserVersion:     string,
  osName:             string,
  osVersion:         string,
  platform:           string,      // navigator.platform
  deviceType:         string,      // 'mobile', 'tablet', 'desktop' (heuristic)
  deviceModel:        string,      // Device model if detectable
  logicalCores:       number,      // navigator.hardwareConcurrency
  ramGib:             number,      // navigator.deviceMemory
  
  // WebAssembly features
  wasmSimd:           boolean,
  wasmThreads:        boolean,
  wasmBulkMemory:     boolean,
  wasmRelaxedSimd:    boolean,
}
```

**Example:**
```javascript
const hardware = await detectHardware();
console.log(`Browser: ${hardware.browserName} ${hardware.browserVersion}`);
console.log(`Hardware: ${hardware.logicalCores} cores, ${hardware.ramGib} GB RAM`);
console.log(`WASM SIMD: ${hardware.wasmSimd ? 'supported' : 'not supported'}`);
```

---

### 3.2 SIMD Verification

#### `verifySIMD()`

Runtime SIMD throughput probe (replaces static `WebAssembly.validate()`).

**Signature:**
```javascript
export async function verifySIMD()
```

**Returns:** Object
```javascript
{
  verified:         'confirmed' | 'false_positive' | 'inconclusive',
  speedupRatio:     number,       // scalarTime / simdTime
  simdTimeMs:       number,       // Execution time of SIMD workload (1000 iters)
  scalarTimeMs:     number,       // Execution time of scalar workload (1000 iters)
}
```

**Classification:**
- **`confirmed`** (ratio > 1.5) — SIMD definitely executing (actual speedup)
- **`false_positive`** (0.8 ≤ ratio ≤ 1.5) — SIMD validation false positive (no speedup)
- **`inconclusive`** (ratio < 0.8) — Measurement error or noise

**Example:**
```javascript
const simd = await verifySIMD();
console.log(`SIMD Verification: ${simd.verified}`);
console.log(`Speedup ratio: ${simd.speedupRatio.toFixed(2)}x`);
if (simd.verified === 'confirmed') {
  console.log('✓ SIMD is actually accelerating computation');
} else {
  console.log('✗ SIMD not working despite WebAssembly.validate() returning true');
}
```

---

### 3.3 Cloud Upload

#### `uploadBenchmarkV3(implementation, result)`

Submit benchmark results to Supabase (if configured).

**Signature:**
```javascript
export async function uploadBenchmarkV3(implementation, result)
```

**Parameters:**
- `implementation` — `'wasm'` or `'pure-js'`
- `result` — Output from `runBenchmarkN()` or `runColdBenchmark()`

**Returns:** `true` if the edge function accepts the upload; otherwise `false`.

**Example:**
```javascript
const result = await runBenchmarkN(50);
const uploaded = await uploadBenchmarkV3('wasm', result);
if (uploaded) {
  console.log('Benchmark uploaded');
} else {
  console.error('Upload failed');
}
```

---

### 3.4 Statistics

`runBenchmarkN()` returns per-phase summaries in `result.timing`. Each phase includes mean, standard deviation, median, percentiles, min/max, confidence-interval bounds, and the CI method.

**Example:**
```javascript
const benchmark = await runBenchmarkN(50);
const stats = benchmark.timing.totalHandshakeMs;

console.log(`Total Handshake Statistics:`);
console.log(`  Mean:    ${stats.mean.toFixed(3)} ms`);
console.log(`  Std dev: ${stats.stdDev.toFixed(3)} ms`);
console.log(`  Median:  ${stats.median.toFixed(3)} ms`);
console.log(`  95% CI:  [${stats.ciLo.toFixed(3)}, ${stats.ciHi.toFixed(3)}]`);
```

---

## 4. Utility Functions

### 4.1 Distribution Functions (for reference)

#### `tDistribution95Percentile(df)`

Get t-distribution critical value for 95% two-tailed CI.

**Parameters:**
- `df` (number) — Degrees of freedom (typically N-1)

**Returns:** number — Critical value

**Example:**
```javascript
const n = 50;
const t_crit = tDistribution95Percentile(n - 1);
console.log(`t-value for 95% CI with ${n} samples: ${t_crit.toFixed(3)}`);
```

---

## 5. Integration Examples

### 5.1 Basic Benchmark Workflow

```javascript
import * as wrapper from './src/js/mlkem768-wrapper.js';

async function runFullBenchmark() {
  // 1. Load WASM
  await wrapper.loadModule();
  
  // 2. Warm-up run
  const warmResult = await wrapper.runBenchmarkN(50);
  console.log(`Warm-start mean: ${warmResult.timing.totalHandshakeMs.mean.toFixed(2)} ms`);
  
  // 3. Cold-start run
  const coldResult = await wrapper.runColdBenchmark();
  console.log(`Cold-start latency: ${coldResult.coldLatencyMs.toFixed(2)} ms`);
  
  // 4. Compare
  const overhead = coldResult.timing.wasmInstantiationMs;
  console.log(`WASM instantiation overhead: ${overhead.toFixed(2)} ms`);
  
  return { warmResult, coldResult };
}

runFullBenchmark().catch(console.error);
```

---

### 5.2 Phase Analysis Workflow

```javascript
import * as wrapper from './src/js/mlkem768-wrapper.js';
import * as telemetry from './src/js/telemetry.js';

async function analyzePhases() {
  await wrapper.loadModule();
  const result = await wrapper.runBenchmarkN(50);
  
  // Group phases by category
  const phases = {
    lattice: ['mlkemKeyGenMs', 'mlkemEncapsMs', 'mlkemDecapsMs'],
    ec: ['x25519KeyGenMs', 'x25519DeriveMs'],
    kdf: ['hkdfMs'],
    aead: ['aesGcmEncryptMs', 'aesGcmDecryptMs'],
    overhead: ['wasmInstantiationMs', 'mallocMs', 'boundaryMs'],
  };
  
  console.log('Phase Breakdown:');
  for (const [category, phaseNames] of Object.entries(phases)) {
    const total = phaseNames.reduce((sum, phase) => sum + (result.timing[phase]?.mean || 0), 0);
    const pct = (total / result.timing.totalHandshakeMs.mean * 100).toFixed(1);
    console.log(`  ${category}: ${total.toFixed(2)} ms (${pct}%)`);
  }
}

analyzePhases().catch(console.error);
```

---

### 5.3 Comparison Workflow (WASM vs. Pure JS)

```javascript
import * as wasm from './src/js/mlkem768-wrapper.js';
import * as purejs from './src/js/purejs-wrapper.js';

async function compareImplementations() {
  await wasm.loadModule();
  
  // Benchmark both
  const [wasmResult, pureResult] = await Promise.all([
    wasm.runBenchmarkN(50),
    purejs.runBenchmarkN(50),
  ]);
  
  // Compare
  const speedup = pureResult.timing.totalHandshakeMs.mean / wasmResult.timing.totalHandshakeMs.mean;
  console.log(`Performance Comparison:`);
  console.log(`  WASM:    ${wasmResult.timing.totalHandshakeMs.mean.toFixed(2)} ms`);
  console.log(`  Pure JS: ${pureResult.timing.totalHandshakeMs.mean.toFixed(2)} ms`);
  console.log(`  Speedup: ${speedup.toFixed(1)}x`);
}

compareImplementations().catch(console.error);
```

---

## 6. Error Handling

### Common Errors & Solutions

| Error | Cause | Solution |
|-------|-------|----------|
| `"Failed to load WASM script"` | Network error or invalid URL | Check URL, verify CORS headers |
| `"WASM module not initialized"` | Forgot to call `loadModule()` | Call `await loadModule()` first |
| `"Length mismatch: 123 vs 1184"` | Wrong key/ciphertext size | Verify buffer sizes match constants |
| `"WebAssembly binary invalid"` | Corrupted `.wasm` file | Re-download or rebuild via `make` |
| `"Math.random() failed"` | Crypto unavailable | Check HTTPS / secure context |

---

## 7. Performance Tips

1. **Batch iterations** — Don't update UI every iteration; batch updates every 5–10 iterations
2. **Use workers** — Offload benchmarking to Web Workers to keep main thread responsive
3. **Minimize allocation** — Reuse typed arrays across iterations (advanced optimization)
4. **Check timer precision** — Access `result.hardware.timerPrecisionMs` to assess measurement noise

---

## 8. Backward Compatibility

### v2 → v3 Migration

The warm benchmark result keeps the timing statistics and hardware metadata nested:

```javascript
result.timing.totalHandshakeMs.mean
result.timing.totalHandshakeMs.ciLo
result.timing.totalHandshakeMs.ciHi
result.hardware.wasmFeatures
result.hardware.browserName
result.hardware.browserVersion
result.iterations                 // Per-iteration raw phase timing objects
result.warmupMode
result.warmupIterations
result.warmupDurationMs
```

Consumers migrating from older flat result objects should update their field paths.

---

## 9. Version History

| Version | Release Date | Breaking Changes |
|---------|--------------|------------------|
| 1.0 | 2026-01-15 | Initial release |
| 2.0 | 2026-04-01 | Refined phases, improved timing |
| 3.0 | 2026-07-20 | None — backward compatible |

---

**Last Updated:** 2026-07-20 | **Version:** 3.0.0 | **Status:** Current
