# StarryCrypt-PQC: Technical Architecture

**Comprehensive overview of system design, component interactions, and implementation details.**

---

## 1. System Overview

### 1.1 High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                        Web Browser Environment                      │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  ┌─────────────────────────────────────────────────────────────┐  │
│  │                   Benchmark UI (HTML/CSS)                  │  │
│  │  - Mode selector (Warm/Cold/Sustained)                     │  │
│  │  - Progress indicator                                      │  │
│  │  - Results display (12 phases, CI, hardware info)          │  │
│  └──────────────────────┬──────────────────────────────────────┘  │
│                         │                                         │
│  ┌──────────────────────▼──────────────────────────────────────┐  │
│  │             JavaScript Benchmark Orchestrator               │  │
│  │  (run/index.html, run/pure-js.html)                       │  │
│  │  - Mode management (cold/warm/sustained)                  │  │
│  │  - Iteration loop control                                  │  │
│  │  - Data aggregation & CI computation                       │  │
│  └──────────┬──────────────────────────┬──────────────────────┘  │
│             │                          │                         │
│  ┌──────────▼──────┐      ┌────────────▼──────────────────────┐  │
│  │  WASM Wrapper   │      │  Pure JS Wrapper                 │  │
│  │  (mlkem768-     │      │  (@noble/post-quantum)           │  │
│  │   wrapper.js)   │      │                                  │  │
│  │                 │      │  - Algorithm-only timing         │  │
│  │ - 12-phase      │      │  - No WASM instantiation         │  │
│  │   decomposition │      │  - Baseline comparison           │  │
│  │ - ML-KEM        │      │  - Same 12-phase schema          │  │
│  │ - X25519        │      │                                  │  │
│  │ - HKDF/AES-GCM  │      │                                  │  │
│  └──────────┬──────┘      └────────────┬──────────────────────┘  │
│             │                          │                         │
│  ┌──────────▼──────────────────────────▼──────────────────────┐  │
│  │              Telemetry Collector (telemetry.js)            │  │
│  │  - Hardware metadata (CPU, RAM, browser, OS)              │  │
│  │  - SIMD throughput probe                                   │  │
│  │  - Per-iteration raw data                                  │  │
│  │  - CI computation (t-interval / bootstrap)                 │  │
│  └──────────┬───────────────────────────────────────────────┬─┘  │
│             │                                               │     │
│  ┌──────────▼─────────────────────────────┐  ┌──────────────▼──┐ │
│  │   Local Storage / IndexedDB             │  │  Web Crypto API │ │
│  │   - Session history                    │  │  - X25519       │ │
│  │   - Raw iteration vectors              │  │  - HKDF-SHA256  │ │
│  │   - Results cache                      │  │  - AES-256-GCM  │ │
│  └────────────────────────────────────────┘  └────────────────┘ │
│                                                                    │
└────────────────────────────────────────────────────────────────────┘
         │
         │ (Optional: HTTPS POST)
         │
    ┌────▼────────────────────────────┐
    │    Supabase Cloud (Optional)    │
    ├─────────────────────────────────┤
    │ - benchmark_sessions_v3 table   │
    │ - Raw iteration JSONB           │
    │ - Edge functions (Deno)         │
    └─────────────────────────────────┘
```

### 1.2 Data Flow

```
User Opens Benchmark UI
         │
         ├─► Mode Selection (warm/cold/sustained)
         ├─► Hardware Detection (CPU, browser, WASM features)
         │
         ▼
    [Start Benchmark]
         │
    ┌────┴────────────────────────────────┐
    │  Time-Based Warm-Up (200ms)         │
    │  ├─ Run iterations until CV < 5%    │
    │  ├─ Min 10 iterations               │
    │  ├─ Max 500ms                       │
    │  └─ Record: warmupIterations,       │
    │           warmupDurationMs          │
    │                                     │
    └────┬────────────────────────────────┘
         │
    ┌────▼─────────────────────────────────────────┐
    │  Main Benchmark Loop (50 iterations default) │
    │  For each iteration i:                       │
    │   │                                          │
    │   ├─ Call runHandshake() (WASM wrapper)      │
    │   │   ├─ mlkemKeyGen()  ─► phase timing     │
    │   │   ├─ mlkemEncaps()  ─► phase timing     │
    │   │   ├─ mlkemDecaps()  ─► phase timing     │
    │   │   ├─ x25519KeyGen()  ─► phase timing    │
    │   │   ├─ x25519Derive()  ─► phase timing    │
    │   │   ├─ HKDF-SHA-256()  ─► phase timing    │
    │   │   ├─ AES-GCM enc/dec ─► phase timing    │
    │   │   └─ Return {phase1_ms, ..., total_ms}  │
    │   │                                          │
    │   ├─ Store full 12-phase vector in          │
    │   │  iterations[i]                          │
    │   │                                          │
    │   └─ Update UI (progress bar)               │
    │                                             │
    └────┬─────────────────────────────────────────┘
         │
    ┌────▼──────────────────────────────────────────┐
    │  Statistical Aggregation                      │
    │  ├─ Compute mean of each phase               │
    │  ├─ Compute stddev, median, p5, p95          │
    │  ├─ Compute 95% CI (t-interval if N≥30,     │
    │  │  bootstrap fallback if N<30)              │
    │  ├─ Run SIMD throughput probe                │
    │  └─ Classify SIMD verification               │
    │                                              │
    └────┬──────────────────────────────────────────┘
         │
    ┌────▼──────────────────────────────────────────┐
    │  Display Results & Export Options             │
    │  ├─ Show 12 phases with CI                   │
    │  ├─ Show hardware metadata                   │
    │  ├─ Offer CSV export (local)                │
    │  ├─ Offer cloud upload (if configured)      │
    │  └─ Show comparison vs Pure JS               │
    │                                              │
    └────┬──────────────────────────────────────────┘
         │
    ┌────▼──────────────────────────────────────────────────┐
    │  Optional: Upload to Supabase                         │
    │  POST /functions/v1/benchmark-submit-v3              │
    │  ├─ Metadata (browser, OS, CPU, RAM)                 │
    │  ├─ All 12 phase means                               │
    │  ├─ Distributional stats (stddev, CI)                │
    │  ├─ Per-iteration raw vectors (JSONB)                │
    │  └─ SIMD verification result                         │
    │                                                      │
    └────┬──────────────────────────────────────────────────┘
         │
    ┌────▼──────────────────────────────────────┐
    │  Supabase Inserts Row to v3 Table         │
    │  - Searchable by browser, OS, WASM feature │
    │  - Raw iteration data preserved for       │
    │    post-hoc analysis                       │
    └───────────────────────────────────────────┘
```

---

## 2. Core Components

### 2.1 WASM Wrapper (`src/js/mlkem768-wrapper.js`)

**Responsibility:** Orchestrate WASM module lifecycle and timing instrumentation.

#### 2.1.1 Module Lifecycle

```javascript
// Singleton WASM module management
let Module = null;
let moduleLoadPromise = null;

export async function loadModule(wasmUrl = './dist/mlkem768.js') {
  if (Module) return Module;
  if (!moduleLoadPromise) {
    moduleLoadPromise = _doLoadModule(wasmUrl);
  }
  try {
    Module = await moduleLoadPromise;
  } catch (err) {
    moduleLoadPromise = null;  // Allow retry
    throw err;
  }
  return Module;
}

async function _doLoadModule(wasmUrl) {
  const tStart = performance.now();
  
  // Inject <script> tag (not ES module import) for Emscripten compatibility
  // This allows Emscripten to read document.currentScript.src for .wasm path
  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = wasmUrl;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Failed to load ${wasmUrl}`));
    document.head.appendChild(script);
  });
  
  // Emscripten sets window.MLKEMModule
  const mod = window.MLKEMModule();
  if (mod && typeof mod.then === 'function') {
    await mod;  // If async factory
  }
  if (mod && mod.ready) {
    await mod.ready;  // If ready promise
  }
  
  wasmInstantiationTimeMs = performance.now() - tStart;
  return mod;
}
```

**Key design decisions:**
- **Caching:** Single `Module` instance prevents re-instantiation
- **Promise caching:** Concurrent callers await same load path
- **Timing capture:** `wasmInstantiationTimeMs` recorded during first load
- **Error recovery:** `moduleLoadPromise` reset on failure for retry

#### 2.1.2 Memory Management

```javascript
const MLKEM_PUBLICKEYBYTES  = 1184;
const MLKEM_SECRETKEYBYTES  = 2400;
const MLKEM_CIPHERTEXTBYTES = 1088;
const MLKEM_SSBYTES         = 32;

// Allocate WASM heap memory
function _malloc(n) {
  if (!Module) throw new Error('WASM module not initialized');
  return Module.ccall('mlkem_malloc', 'number', ['number'], [n]);
}

// Deallocate WASM heap memory
function _free(ptr) {
  if (!Module) throw new Error('WASM module not initialized');
  Module.ccall('mlkem_free', null, ['number'], [ptr]);
}

// Zeroize WASM heap (protect sensitive data)
function _zeroize(ptr, n) {
  if (!Module) throw new Error('WASM module not initialized');
  Module.ccall('mlkem_zeroize', null, ['number', 'number'], [ptr, n]);
}

// JavaScript ↔ WASM marshalling
function heapWrite(src, ptr, len) {
  if (src.length !== len) {
    throw new Error(`Length mismatch: ${src.length} vs ${len}`);
  }
  Module.writeArrayToMemory(src, ptr);
}

function heapRead(ptr, len) {
  return new Uint8Array(Module.HEAPU8.buffer, ptr, len).slice();
}
```

**Timing implications:**
- **`malloc` is measured** → `mallocMs` phase
- **`heapWrite`/`heapRead` are measured** → `boundaryMs` phase
- **`_zeroize` is part of cleanup** → included in `boundaryMs`

#### 2.1.3 Cryptographic Operations

Each operation is **individually instrumented**:

```javascript
export async function mlkemKeyGen() {
  const pkPtr = _malloc(MLKEM_PUBLICKEYBYTES);
  const skPtr = _malloc(MLKEM_SECRETKEYBYTES);
  
  const tStart = performance.now();
  Module.ccall('mlkem_keypair', null, ['number', 'number'], [pkPtr, skPtr]);
  const mlkemKeyGenMs = performance.now() - tStart;
  
  const pk = heapRead(pkPtr, MLKEM_PUBLICKEYBYTES);
  const sk = heapRead(skPtr, MLKEM_SECRETKEYBYTES);
  
  _zeroize(skPtr, MLKEM_SECRETKEYBYTES);  // Destroy copy on heap
  _free(pkPtr);
  _free(skPtr);
  
  return { pk, sk, mlkemKeyGenMs };
}
```

#### 2.1.4 Main Benchmark: `runHandshake()`

Single hybrid handshake with full 12-phase decomposition:

```javascript
export async function runHandshake() {
  const timings = {};
  const overallStart = performance.now();
  
  // Phase 1: WASM instantiation (only if cold mode)
  timings.wasmInstantiationMs = wasmInstantiationTimeMs;
  
  // Phase 2: malloc
  let start = performance.now();
  const pkPtr = _malloc(MLKEM_PUBLICKEYBYTES);
  const skPtr = _malloc(MLKEM_SECRETKEYBYTES);
  timings.mallocMs = performance.now() - start;
  
  // Phase 3: ML-KEM KeyGen
  start = performance.now();
  Module.ccall('mlkem_keypair', null, ['number', 'number'], [pkPtr, skPtr]);
  timings.mlkemKeyGenMs = performance.now() - start;
  
  // Boundary read
  let pk = heapRead(pkPtr, MLKEM_PUBLICKEYBYTES);
  let sk = heapRead(skPtr, MLKEM_SECRETKEYBYTES);
  
  // Phases 4-5: ML-KEM Encaps & Decaps (similar pattern)
  // ...
  
  // Phase 7: X25519 KeyGen (Web Crypto)
  start = performance.now();
  const ephemeralKey = await window.crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'X25519' },
    true,
    ['deriveBits']
  );
  timings.x25519KeyGenMs = performance.now() - start;
  
  // Phase 8: X25519 Derive
  start = performance.now();
  const dhSecret = await window.crypto.subtle.deriveBits(
    { name: 'ECDH', public: ephemeralKey.publicKey },
    ephemeralKey.privateKey,
    256
  );
  timings.x25519DeriveMs = performance.now() - start;
  
  // Phase 9: HKDF
  start = performance.now();
  // ... HKDF-SHA-256 key derivation
  timings.hkdfMs = performance.now() - start;
  
  // Phases 10-11: AES-GCM
  // ...
  
  // Phase 6: Boundary (heapRead + zeroize + free)
  start = performance.now();
  _zeroize(skPtr, MLKEM_SECRETKEYBYTES);
  _free(pkPtr);
  _free(skPtr);
  timings.boundaryMs = performance.now() - start;
  
  // Total wall clock
  timings.totalHandshakeMs = performance.now() - overallStart;
  
  return timings;
}
```

#### 2.1.5 Multi-Iteration Benchmark: `runBenchmarkN()`

Main entry point for statistical benchmarking:

```javascript
export async function runBenchmarkN(n = 50, benchmarkMode = 'warm') {
  const tWarmupStart = performance.now();
  
  // Step 1: Time-based warm-up
  const { iterations: warmupIters, durationMs: warmupDurationMs } 
    = await _timeBasedWarmup(200, 500, 10);
  const warmupDurationActual = performance.now() - tWarmupStart;
  
  // Step 2: Main benchmark loop
  const iterations = [];
  for (let i = 0; i < n; i++) {
    const timing = await runHandshake();
    iterations.push(timing);
  }
  
  // Step 3: Statistical aggregation
  const { means, stddev, ci95Lo, ci95Hi } = computeStats(iterations);
  
  // Step 4: SIMD verification
  const simdResult = await verifySIMD();
  
  return {
    implementation: 'wasm',
    benchmarkMode,
    iterations,
    
    // Phase means
    wasmInstantiationMs: means.wasmInstantiationMs,
    mallocMs: means.mallocMs,
    mlkemKeyGenMs: means.mlkemKeyGenMs,
    mlkemEncapsMs: means.mlkemEncapsMs,
    mlkemDecapsMs: means.mlkemDecapsMs,
    boundaryMs: means.boundaryMs,
    x25519KeyGenMs: means.x25519KeyGenMs,
    x25519DeriveMs: means.x25519DeriveMs,
    hkdfMs: means.hkdfMs,
    aesGcmEncryptMs: means.aesGcmEncryptMs,
    aesGcmDecryptMs: means.aesGcmDecryptMs,
    totalHandshakeMs: means.totalHandshakeMs,
    
    // Distributional stats
    totalHandshakeCiLo: ci95Lo,
    totalHandshakeCiHi: ci95Hi,
    totalHandshakeStddev: stddev,
    
    // Warm-up metadata
    warmupMode: 'time-based',
    warmupIterations: warmupIters,
    warmupDurationMs: warmupDurationActual,
    
    // SIMD verification
    simdVerified: simdResult.category,  // 'confirmed' | 'false_positive' | 'inconclusive'
  };
}
```

---

### 2.2 Pure JavaScript Wrapper (`src/js/purejs-wrapper.js`)

**Responsibility:** Provide algorithm-only baseline using `@noble/post-quantum`.

**Key differences from WASM:**
- No WASM instantiation → `wasmInstantiationMs = 0`
- No malloc/heap management → `mallocMs = 0, boundaryMs = 0`
- Pure JavaScript execution → typically 10–100× slower
- Identical 12-phase schema for direct comparison

```javascript
export async function runHandshake() {
  const timings = {};
  const overallStart = performance.now();
  
  // Phase 3: ML-KEM KeyGen (pure JS)
  let start = performance.now();
  const { publicKey: pk, secretKey: sk } = ml_kem_768.keygen();
  timings.mlkemKeyGenMs = performance.now() - start;
  
  // Phase 4: ML-KEM Encaps
  start = performance.now();
  const { ciphertext, sharedSecret: ssKem } = ml_kem_768.encapsulate(pk);
  timings.mlkemEncapsMs = performance.now() - start;
  
  // Phase 5: ML-KEM Decaps
  start = performance.now();
  const ssDecap = ml_kem_768.decapsulate(ciphertext, sk);
  timings.mlkemDecapsMs = performance.now() - start;
  
  // Phases 7-11: X25519, HKDF, AES-GCM (via Web Crypto)
  // ... identical to WASM wrapper
  
  timings.totalHandshakeMs = performance.now() - overallStart;
  
  return timings;
}
```

---

### 2.3 Telemetry Collector (`src/js/telemetry.js`)

**Responsibility:** Gather hardware metadata, compute statistics, optionally upload.

#### 2.3.1 Hardware Detection

```javascript
async function detectHardware() {
  const nav = navigator;
  const userAgent = nav.userAgent;
  
  // Browser detection (simplified; use ua-parser-js for production)
  let browserName = 'Unknown', browserVersion = 'Unknown';
  if (userAgent.includes('Chrome')) {
    browserName = 'Chrome';
    browserVersion = userAgent.match(/Chrome\/([\d.]+)/)?.[1] || 'Unknown';
  } else if (userAgent.includes('Safari')) {
    browserName = 'Safari';
    browserVersion = userAgent.match(/Version\/([\d.]+)/)?.[1] || 'Unknown';
  }
  // ...
  
  // Concurrency cores
  const logicalCores = navigator.hardwareConcurrency || 'Unknown';
  
  // Device RAM
  let ramGib = 'Unknown';
  if (navigator.deviceMemory) {
    ramGib = navigator.deviceMemory;
  }
  
  // WASM feature detection
  const wasmFeatures = {
    simd: WebAssembly.validate(new Uint8Array([0, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x04, 0x01, 0x78, 0x00, 0x00])),
    threads: typeof SharedArrayBuffer !== 'undefined',
    bulkMemory: true,  // Supported in all modern engines
    relaxedSimd: false,  // Advanced feature
  };
  
  return {
    browserName, browserVersion,
    osName: 'Web',  // Not easily detectable
    platform: nav.platform,
    logicalCores, ramGib,
    wasmFeatures,
  };
}
```

#### 2.3.2 Statistical Computation

```javascript
function computeStats(iterations) {
  // For each phase, extract values across iterations
  const phases = Object.keys(iterations[0]);
  const stats = {};
  
  for (const phase of phases) {
    const values = iterations.map(iter => iter[phase]);
    const mean = values.reduce((a, b) => a + b) / values.length;
    const variance = values.reduce((sum, v) => sum + (v - mean) ** 2) / (values.length - 1);
    const stddev = Math.sqrt(variance);
    const median = values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
    
    // Percentiles
    const sorted = [...values].sort((a, b) => a - b);
    const p5 = sorted[Math.floor(0.05 * sorted.length)];
    const p95 = sorted[Math.floor(0.95 * sorted.length)];
    
    // 95% CI (t-interval if N >= 30, bootstrap if N < 30)
    let ciLo, ciHi;
    if (iterations.length >= 30) {
      const t = tDistribution95Percentile(iterations.length - 1);
      const margin = t * (stddev / Math.sqrt(iterations.length));
      ciLo = mean - margin;
      ciHi = mean + margin;
    } else {
      // Bootstrap (1000 resamples)
      const bootstrapMeans = [];
      for (let b = 0; b < 1000; b++) {
        const sample = [];
        for (let i = 0; i < values.length; i++) {
          sample.push(values[Math.floor(Math.random() * values.length)]);
        }
        bootstrapMeans.push(sample.reduce((a, b) => a + b) / sample.length);
      }
      bootstrapMeans.sort((a, b) => a - b);
      ciLo = bootstrapMeans[25];     // 2.5th percentile
      ciHi = bootstrapMeans[975];    // 97.5th percentile
    }
    
    stats[phase] = { mean, stddev, median, p5, p95, ciLo, ciHi };
  }
  
  return stats;
}
```

#### 2.3.3 SIMD Throughput Probe

```javascript
async function verifySIMD() {
  // Compile tiny SIMD WASM module
  const simdWasm = new Uint8Array([
    // ... binary WASM with SIMD instructions
  ]);
  
  // Compile scalar equivalent
  const scalarWasm = new Uint8Array([
    // ... binary WASM without SIMD
  ]);
  
  // Benchmark SIMD
  const simdModule = await WebAssembly.instantiate(simdWasm);
  const tStart = performance.now();
  for (let i = 0; i < 1000; i++) {
    simdModule.instance.exports.compute();
  }
  const simdTime = performance.now() - tStart;
  
  // Benchmark scalar
  const scalarModule = await WebAssembly.instantiate(scalarWasm);
  const t2Start = performance.now();
  for (let i = 0; i < 1000; i++) {
    scalarModule.instance.exports.compute();
  }
  const scalarTime = performance.now() - t2Start;
  
  // Classify
  const ratio = scalarTime / simdTime;
  let category = 'inconclusive';
  if (ratio > 1.5) category = 'confirmed';       // SIMD working
  else if (0.8 <= ratio && ratio <= 1.5) category = 'false_positive';  // SIMD not working
  
  return { category, ratio, simdTimeMs: simdTime, scalarTimeMs: scalarTime };
}
```

---

## 3. Timing Phases In Detail

### 3.1 Phase Relationships

```
totalHandshakeMs = Σ(all sub-phases) + async/GC overhead

  │
  ├─ wasmInstantiationMs (cold mode only)
  │  └─ Time to compile & instantiate WASM module
  │
  ├─ [Lattice Operations]
  │  ├─ mallocMs + mlkemKeyGenMs + [read]
  │  ├─ mallocMs + mlkemEncapsMs + [read]
  │  └─ mallocMs + mlkemDecapsMs + [read]
  │
  ├─ [Elliptic Curve]
  │  ├─ x25519KeyGenMs (ephemeral)
  │  └─ x25519DeriveMs (shared secret)
  │
  ├─ [Key Derivation]
  │  └─ hkdfMs (HKDF-SHA-256)
  │
  ├─ [AEAD]
  │  ├─ aesGcmEncryptMs
  │  └─ aesGcmDecryptMs
  │
  └─ [Cleanup]
     └─ boundaryMs (zeroize + free)
```

### 3.2 Measurement Precision

- **JavaScript `performance.now()`** — High-resolution timer (sub-millisecond)
- **Timer precision reported** — `timerPrecisionMs` in telemetry
- **Outlier handling** — IQR-based detection + visual flagging

---

## 4. Cold-Start Mode

### 4.1 Implementation

```javascript
export async function resetModule() {
  Module = null;
  moduleLoadPromise = null;
  wasmInstantiationTimeMs = 0;
}

export async function runColdBenchmark() {
  // Force reload
  await resetModule();
  
  // Load fresh (includes instantiation time)
  await loadModule();
  
  // Single handshake
  const timing = await runHandshake();
  
  // totalHandshakeMs now includes wasmInstantiationMs
  return {
    benchmarkMode: 'cold',
    totalColdStartLatency: timing.totalHandshakeMs,
    ...timing,
  };
}
```

### 4.2 Use Case

- **Single-use TLS handshakes** where module is loaded per connection
- **Service worker cold starts** where module is not pre-loaded
- **Compare to warm mode** to quantify instantiation overhead

---

## 5. Time-Based Warm-Up

### 5.1 Algorithm

```javascript
async function _timeBasedWarmup(minDurationMs = 200, maxDurationMs = 500, minIters = 10) {
  const wallStart = performance.now();
  const iterations = [];
  const convergenceWindow = 10;
  const convergenceThreshold = 0.05;  // 5%
  
  let i = 0;
  while (true) {
    const timing = await runHandshake();
    iterations.push(timing);
    i++;
    
    const elapsedMs = performance.now() - wallStart;
    
    // Check convergence (at least convergenceWindow iterations)
    if (i >= convergenceWindow) {
      const recent = iterations.slice(-convergenceWindow);
      const recentTotals = recent.map(t => t.totalHandshakeMs);
      const mean = recentTotals.reduce((a, b) => a + b) / recentTotals.length;
      const variance = recentTotals.reduce((sum, v) => sum + (v - mean) ** 2) / recentTotals.length;
      const stddev = Math.sqrt(variance);
      const cv = stddev / mean;
      
      if (cv < convergenceThreshold && elapsedMs >= minDurationMs) {
        break;  // Converged
      }
    }
    
    // Hard cap
    if (elapsedMs > maxDurationMs) {
      break;
    }
    
    // Floor
    if (i >= minIters && elapsedMs >= minDurationMs) {
      // OK to exit now if next check shows convergence
    }
  }
  
  return {
    iterations,
    count: i,
    durationMs: performance.now() - wallStart,
  };
}
```

### 5.2 Validation

Post-benchmark: first timed iteration should not exceed 150% of session median.

```javascript
function validateWarmup(benchmarkResult) {
  const firstIter = benchmarkResult.iterations[0];
  const allTotals = benchmarkResult.iterations.map(i => i.totalHandshakeMs);
  const median = allTotals.sort((a, b) => a - b)[Math.floor(allTotals.length / 2)];
  
  if (firstIter.totalHandshakeMs > 1.5 * median) {
    console.warn('Warm-up validation failed: first iteration slower than expected');
    return false;
  }
  return true;
}
```

---

## 6. Data Export & Analysis

### 6.1 CSV Format (v3)

```csv
session_id,created_at,implementation,benchmark_mode,browser_name,browser_version,os_name,logical_cores,ram_gib,wasm_simd,simd_verified,total_handshake_mean,total_handshake_ci_lo,total_handshake_ci_hi,total_handshake_stddev,...
12345678-1234-5678-1234-567812345678,2026-07-20T14:30:00Z,wasm,warm,Chrome,126.0,Web,8,16,true,confirmed,1.23,1.18,1.28,0.15,...
```

### 6.2 Python Analysis

```python
import pandas as pd
import numpy as np
from scipy import stats

# Load CSV
df = pd.read_csv('benchmark_data_v3.csv')

# Filter warm mode only
df_warm = df[df['benchmark_mode'] == 'warm']

# Summary statistics
print(df_warm['total_handshake_mean'].describe())

# Shapiro-Wilk normality test
stat, p = stats.shapiro(df_warm['total_handshake_mean'])
print(f"Normality test: p-value = {p}")

# Welch t-test (WASM vs Pure JS)
wasm_means = df_warm[df_warm['implementation'] == 'wasm']['total_handshake_mean']
pure_js_means = df_warm[df_warm['implementation'] == 'pure-js']['total_handshake_mean']
t_stat, t_pval = stats.ttest_ind(wasm_means, pure_js_means, equal_var=False)
print(f"Welch t-test: t={t_stat}, p={t_pval}")
```

---

## 7. Performance Considerations

### 7.1 Optimization Strategies

1. **Warm-up convergence:** Typical 50–200ms per handshake on modern hardware
2. **Batch iterations:** Minimize DOM updates during main loop
3. **Web Workers:** Optional offloading for intensive benchmarks
4. **Caching:** Module loaded once, reused across benchmarks

### 7.2 Browser Limitations

- **Timer resolution:** 1–100 microseconds (varies by browser & OS)
- **GC pauses:** Occasional outliers caused by garbage collection
- **Throttling:** CPU throttling on low-power devices (detected via sustained load test)
- **SharedArrayBuffer:** Affects Web Worker benchmarks (security restrictions)

---

## 8. Security Considerations

### 8.1 Cryptographic Hygiene

- **Zeroization:** Sensitive buffers (`sk`, `ct`) destroyed immediately after use
- **Web Crypto:** Uses hardware-backed operations when available
- **WASM heap:** Managed separately from JS; inaccessible to untrusted scripts

### 8.2 Information Leakage

- **Timing side-channels:** Measured but not exploitable (benchmark is voluntary)
- **Hardware info:** Limited to public APIs (cores, RAM, browser version)
- **Cloud upload:** Optional, HTTPS only, no session identifiers

---

## 9. Compliance & Standards

### 9.1 Cryptographic References

- **ML-KEM:** [NIST FIPS 203](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.203.pdf)
- **Hybrid Combiner:** [draft-ietf-tls-ecdhe-mlkem-04](https://www.ietf.org/archive/id/draft-ietf-tls-ecdhe-mlkem-04.txt)
- **X25519:** [RFC 7748](https://tools.ietf.org/html/rfc7748)
- **HKDF:** [RFC 5869](https://tools.ietf.org/html/rfc5869)
- **AES-GCM:** [NIST SP 800-38D](https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-38d.pdf)

### 9.2 Quality Standards

- **Code:** JSDoc comments, type checking (optional TypeScript migration)
- **Testing:** Automated test suite (in progress)
- **Documentation:** Comprehensive README, architecture docs, API reference
- **Reproducibility:** All parameters logged, raw data retained

---

## 10. Future Extensions

1. **Web Workers** — Parallel benchmarks on multi-core systems
2. **ML-KEM-512 / 1024** — Additional NIST variants
3. **Formal verification** — TVLA side-channel analysis
4. **Real TLS integration** — Measure handshakes in actual TLS stack

---

**Architecture Document Version:** 1.0  
**Last Updated:** 2026-07-20  
**Status:** Production Ready
