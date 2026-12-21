/**
 * ML-KEM-768 (FIPS 203) Hybrid Wrapper
 * Combines ML-KEM shared secret with X25519 using HKDF-SHA-256 (Web Crypto API)
 */

import {
    detectWasmFeatures,
    measureTimerPrecision,
    measureBaselineMips,
    simdThroughputProbe,
    timeBasedWarmup,
    summarizeTimingResults,
    computeSustainedStats,
    trackTabVisibility,
    validateMlkemEncapsulationKey
} from './benchmark-utils.js';

const MLKEM_PUBLICKEYBYTES = 1184;
const MLKEM_SECRETKEYBYTES = 2400;
const MLKEM_CIPHERTEXTBYTES = 1088;
const MLKEM_SSBYTES = 32;

let Module = null;
let moduleLoadPromise = null;
let wasmInstantiationTimeMs = 0;

/** Load the WASM module. Call once before any operations. */
export async function loadModule(wasmUrl = './dist/mlkem768.js') {
    if (Module) return Module;
    // Cache the in-flight promise so concurrent callers all await the same
    // load/init path and only one <script> tag is ever injected.
    if (!moduleLoadPromise) {
        moduleLoadPromise = _doLoadModule(wasmUrl);
    }
    try {
        Module = await moduleLoadPromise;
    } catch (err) {
        moduleLoadPromise = null; // allow retry on failure
        throw err;
    }
    return Module;
}

async function _doLoadModule(wasmUrl) {
    const tStart = performance.now();
    // mlkem768.js is an Emscripten classic (non-module) build.  Loading it via
    // dynamic import() would return an empty module with no .default export,
    // and would also break WASM path resolution because document.currentScript
    // is null inside ES modules.  Instead inject a plain <script> tag so the
    // file runs in global scope, sets window.MLKEMModule, and lets Emscripten
    // read document.currentScript.src to derive the correct .wasm path.
    if (typeof window.MLKEMModule !== 'function') {
        const container = document.head || document.body || document.documentElement;
        if (!container) throw new Error('Cannot inject WASM script: no DOM container found');
        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = wasmUrl;
            script.dataset.mlkemWasm = 'true';
            script.onload = resolve;
            script.onerror = () => reject(new Error('Failed to load WASM script: ' + wasmUrl));
            container.appendChild(script);
        });
    }
    if (typeof window.MLKEMModule !== 'function') {
        throw new Error(
            `WASM factory (window.MLKEMModule) was not defined after loading "${wasmUrl}". ` +
            'Verify the URL points to the correct Emscripten build.'
        );
    }
    let mod = window.MLKEMModule();
    // Emscripten may return either the Module directly or a Promise
    if (mod && typeof mod.then === 'function') {
        mod = await mod;
    }
    // If there's a ready promise, wait for it
    if (mod && mod.ready && typeof mod.ready.then === 'function') {
        await mod.ready;
    }
    if (!mod || !mod.HEAPU8) {
        throw new Error(
            `WASM module loaded but heap not initialized. ` +
            'This usually means the .wasm binary failed to load (check network tab for 404).'
        );
    }
    wasmInstantiationTimeMs = performance.now() - tStart;
    return mod;
}

function _malloc(n) {
    if (!Module) throw new Error('WASM module not initialized');
    const ptr = Module.ccall('mlkem_malloc', 'number', ['number'], [n]);
    if (!ptr) throw new Error(`WASM out of memory: mlkem_malloc(${n}) returned NULL`);
    return ptr;
}
function _free(ptr) {
    if (!Module) throw new Error('WASM module not initialized');
    Module.ccall('mlkem_free', null, ['number'], [ptr]);
}
function _zeroize(ptr, n) {
    if (!Module) throw new Error('WASM module not initialized');
    Module.ccall('mlkem_zeroize', null, ['number', 'number'], [ptr, n]);
}
function heapWrite(src, ptr, len) {
    if (!Module) throw new Error('WASM module not initialized');
    if (src.length !== len) throw new Error(`heapWrite: src.length (${src.length}) !== expected len (${len})`);
    Module.writeArrayToMemory(src, ptr);
}
function heapRead(ptr, len) {
    if (!Module || !Module.HEAPU8) throw new Error('WASM heap not initialized');
    return new Uint8Array(Module.HEAPU8.buffer, ptr, len).slice();
}

/** Generate ML-KEM-768 keypair. Returns {pk, sk, timeMs}. */
export async function mlkemKeyGen() {
    let pkPtr = 0;
    let skPtr = 0;
    try {
        pkPtr = _malloc(MLKEM_PUBLICKEYBYTES);
        skPtr = _malloc(MLKEM_SECRETKEYBYTES);
        const t0 = performance.now();
        const ret = Module.ccall('mlkem_keypair', 'number', ['number', 'number'], [pkPtr, skPtr]);
        const t1 = performance.now();
        if (ret !== 0) throw new Error('mlkem_keypair failed: ' + ret);
        const pk = heapRead(pkPtr, MLKEM_PUBLICKEYBYTES);
        const sk = heapRead(skPtr, MLKEM_SECRETKEYBYTES);
        return { pk, sk, timeMs: t1 - t0 };
    } finally {
        if (skPtr) {
            _zeroize(skPtr, MLKEM_SECRETKEYBYTES); /* sk is secret — wipe before free */
            _free(skPtr);
        }
        if (pkPtr) _free(pkPtr); /* pk is public — zeroization not required */
    }
}

/** Encapsulate to a public key. Returns {ct, ss, timeMs}. */
export async function mlkemEncaps(pk) {
    validateMlkemEncapsulationKey(pk);
    let ctPtr = 0;
    let ssPtr = 0;
    let pkPtr = 0;
    try {
        ctPtr = _malloc(MLKEM_CIPHERTEXTBYTES);
        ssPtr = _malloc(MLKEM_SSBYTES);
        pkPtr = _malloc(MLKEM_PUBLICKEYBYTES);
        heapWrite(pk, pkPtr, MLKEM_PUBLICKEYBYTES);
        const t0 = performance.now();
        const ret = Module.ccall('mlkem_enc', 'number', ['number', 'number', 'number'], [ctPtr, ssPtr, pkPtr]);
        const t1 = performance.now();
        if (ret !== 0) throw new Error('mlkem_enc failed: ' + ret);
        const ct = heapRead(ctPtr, MLKEM_CIPHERTEXTBYTES);
        const ss = heapRead(ssPtr, MLKEM_SSBYTES);
        return { ct, ss, timeMs: t1 - t0 };
    } finally {
        if (ssPtr) _zeroize(ssPtr, MLKEM_SSBYTES);
        if (pkPtr) _zeroize(pkPtr, MLKEM_PUBLICKEYBYTES);
        if (ctPtr) _free(ctPtr);
        if (ssPtr) _free(ssPtr);
        if (pkPtr) _free(pkPtr);
    }
}

/**
 * Verify FIPS 203 §7.3 decapsulation key integrity:
 * SHA3-256(sk[1152..2336]) must equal sk[2336..2368] (constant-time compare).
 */
function _validateDecapsulationKeyOnHeap(skPtr) {
    const EK_OFFSET = 1152;
    const H_OFFSET = 2336;
    const hPtr = _malloc(32);
    try {
        Module.ccall('sha3_256_wasm', null, ['number', 'number', 'number'], [hPtr, skPtr + EK_OFFSET, MLKEM_PUBLICKEYBYTES]);
        const computed = Module.HEAPU8.subarray(hPtr, hPtr + 32);
        const embedded = Module.HEAPU8.subarray(skPtr + H_OFFSET, skPtr + H_OFFSET + 32);
        let diff = 0;
        for (let i = 0; i < 32; i++) {
            diff |= computed[i] ^ embedded[i];
        }
        if (diff !== 0) {
            throw new Error('Invalid ML-KEM-768 decapsulation key: H(ek) hash check failed (FIPS 203 §7.3)');
        }
    } finally {
        _zeroize(hPtr, 32);
        _free(hPtr);
    }
}

/** Decapsulate with a secret key. Returns {ss, timeMs}. */
export async function mlkemDecaps(ct, sk) {
    if (ct.length !== MLKEM_CIPHERTEXTBYTES) throw new Error('Bad ct length');
    if (sk.length !== MLKEM_SECRETKEYBYTES) throw new Error('Bad sk length');
    let ssPtr = 0;
    let ctPtr = 0;
    let skPtr = 0;
    try {
        ssPtr = _malloc(MLKEM_SSBYTES);
        ctPtr = _malloc(MLKEM_CIPHERTEXTBYTES);
        skPtr = _malloc(MLKEM_SECRETKEYBYTES);
        heapWrite(ct, ctPtr, MLKEM_CIPHERTEXTBYTES);
        heapWrite(sk, skPtr, MLKEM_SECRETKEYBYTES);
        _validateDecapsulationKeyOnHeap(skPtr);
        const t0 = performance.now();
        const ret = Module.ccall('mlkem_dec', 'number', ['number', 'number', 'number'], [ssPtr, ctPtr, skPtr]);
        const t1 = performance.now();
        if (ret !== 0) throw new Error('mlkem_dec failed: ' + ret);
        const ss = heapRead(ssPtr, MLKEM_SSBYTES);
        return { ss, timeMs: t1 - t0 };
    } finally {
        if (ssPtr) _zeroize(ssPtr, MLKEM_SSBYTES);
        if (skPtr) _zeroize(skPtr, MLKEM_SECRETKEYBYTES);
        if (ssPtr) _free(ssPtr);
        if (ctPtr) _free(ctPtr);
        if (skPtr) _free(skPtr);
    }
}

/** Check if X25519 is supported by the browser's WebCrypto implementation. */
let _x25519Supported = null;
export async function checkX25519Support() {
    if (_x25519Supported !== null) return _x25519Supported;
    try {
        await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
        _x25519Supported = true;
    } catch (e) {
        _x25519Supported = false;
    }
    return _x25519Supported;
}

/**
 * X25519 Key Generation via Web Crypto API.
 * Returns the CryptoKey handle directly — private scalar is never exported to JS heap.
 */
export async function x25519KeyGen() {
    const kp = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
    const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    return { publicKey: pub, privateKey: kp.privateKey };
}

/**
 * X25519 shared secret derivation via Web Crypto API.
 * @param {CryptoKey} privateKey — the CryptoKey returned by x25519KeyGen.
 * @param {Uint8Array} peerPublicKey — the peer's 32-byte raw public key.
 */
export async function x25519Derive(privateKey, peerPublicKey) {
    const pub = await crypto.subtle.importKey('raw', peerPublicKey, { name: 'X25519' }, false, []);
    const bits = await crypto.subtle.deriveBits({ name: 'X25519', public: pub }, privateKey, 256);
    const ss = new Uint8Array(bits);
    /* All-zero shared secret check per RFC 8446 §4.2.8 / draft-ietf-tls-ecdhe-mlkem-04 §4.3 */
    if (ss.every(b => b === 0)) {
        throw new Error('X25519 shared secret is all-zero (invalid peer public key or small-order point)');
    }
    return ss;
}

/** HKDF-SHA-256 via Web Crypto API. */
export async function hkdfSha256(ikm, salt, info, outLen = 32) {
    const base = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({
        name: 'HKDF',
        hash: 'SHA-256',
        salt: salt,
        info: info
    }, base, outLen * 8);
    return new Uint8Array(bits);
}

/** AES-256-GCM encrypt via Web Crypto API. */
export async function aesGcmEncrypt(key, plaintext, iv) {
    const cryptoKey = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, cryptoKey, plaintext);
    return new Uint8Array(ciphertext);
}

/** AES-256-GCM decrypt via Web Crypto API. */
export async function aesGcmDecrypt(key, ciphertext, iv) {
    const cryptoKey = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, cryptoKey, ciphertext);
    return new Uint8Array(plaintext);
}

/**
 * Hybrid key derivation: ML-KEM ss || X25519 ss -> HKDF-SHA-256 -> AES-256-GCM key.
 * Concatenation order follows draft-ietf-tls-ecdhe-mlkem-04 §4.3 (ML-KEM first).
 * Info string provides application-level domain separation per RFC 5869 §3.2.
 */
export async function deriveSessionKey(mlkemSS, x25519SS, context = new TextEncoder().encode('Starrycrypt-PQC v1 | X25519MLKEM768 | AES-256-GCM')) {
    if (mlkemSS.length !== 32 || x25519SS.length !== 32) throw new Error('Bad SS lengths');
    const combined = new Uint8Array(64);
    combined.set(mlkemSS, 0);
    combined.set(x25519SS, 32);
    const salt = new Uint8Array(0); /* empty salt per HKDF spec */
    const key = await hkdfSha256(combined, salt, context, 32);
    /* zeroize intermediate */
    combined.fill(0);
    return key;
}

/**
 * Gather structured, non-identifiable device metadata for reproducible benchmarking.
 *
 * Priority order:
 *   1. UA Client Hints API (Chrome/Edge ≥89) — most accurate on Android/Windows.
 *   2. UA string regex fallback              — covers Firefox, Safari, older browsers.
 *
 * Additional probes (IEEE-quality research metadata):
 *   3. WASM feature detection — SIMD, threads, bulk-memory, relaxed-SIMD.
 *   4. Timer precision        — measures actual performance.now() tick granularity.
 *   5. Tab visibility state   — flags background-tab throttling as data quality signal.
 *   6. Baseline throughput    — JS-MIPS normalization factor for cross-device comparison.
 */
export async function getHardwareMeta() {
    const ram   = navigator.deviceMemory      || null;
    const cores = navigator.hardwareConcurrency || null;
    const ua    = navigator.userAgent;

    let osName       = 'unknown';
    let osVersion    = 'unknown';
    let browserName  = 'unknown';
    let browserVer   = 'unknown';
    let deviceType   = 'unknown';
    let deviceModel  = 'unknown';
    let architecture = 'unknown';
    let platform     = navigator.userAgentData?.platform ?? navigator.platform ?? 'unknown';

    /* ── 1. UA Client Hints (Chromium-based browsers) ─────────────────── */
    if (navigator.userAgentData) {
        try {
            const h = await navigator.userAgentData.getHighEntropyValues([
                'platform', 'platformVersion', 'architecture',
                'model', 'mobile', 'fullVersionList'
            ]);
            platform     = h.platform    || platform;
            osName       = h.platform    || 'unknown';
            osVersion    = h.platformVersion || 'unknown';
            deviceType   = h.mobile ? 'mobile' : 'desktop';
            deviceModel  = h.model   || 'unknown';
            architecture = h.architecture || 'unknown';

            /* Filter out "Not A;Brand" noise and pick the real browser */
            const real = (h.fullVersionList || [])
                .filter(b => !/not.?a.?brand/i.test(b.brand) && b.brand !== 'Chromium')
                .sort((a, b) => {
                    const rank = ['Chrome', 'Edge', 'Opera', 'Samsung Internet'];
                    return (rank.indexOf(a.brand) < 0 ? 99 : rank.indexOf(a.brand)) -
                           (rank.indexOf(b.brand) < 0 ? 99 : rank.indexOf(b.brand));
                })[0];
            if (real) { browserName = real.brand; browserVer = real.version; }
        } catch (_) { /* fall through to UA regex */ }
    }

    /* ── 2. UA string regex fallback ──────────────────────────────────── */
    if (osName === 'unknown') {
        if      (/Android ([\d.]+)/i.test(ua)) { osName = 'Android'; osVersion = RegExp.$1; deviceType = 'mobile'; }
        else if (/iPhone OS ([\d_]+)/i.test(ua)) { osName = 'iOS'; osVersion = RegExp.$1.replace(/_/g,'.'); deviceType = 'mobile'; }
        else if (/iPad.*OS ([\d_]+)/i.test(ua)) { osName = 'iPadOS'; osVersion = RegExp.$1.replace(/_/g,'.'); deviceType = 'tablet'; }
        else if (/Windows NT ([\d.]+)/i.test(ua)) { osName = 'Windows'; osVersion = RegExp.$1; deviceType = 'desktop'; }
        else if (/Mac OS X ([\d_]+)/i.test(ua)) { osName = 'macOS'; osVersion = RegExp.$1.replace(/_/g,'.'); deviceType = 'desktop'; }
        else if (/Linux/i.test(ua)) { osName = 'Linux'; deviceType = 'desktop'; }
        else if (/CrOS/i.test(ua)) { osName = 'ChromeOS'; deviceType = 'desktop'; }
    }

    if (architecture === 'unknown') {
        if (/arm/i.test(ua) || /aarch64/i.test(ua) || /apple.*cpu/i.test(ua)) {
            architecture = 'arm';
        } else if (/intel/i.test(ua) || /amd64/i.test(ua) || /x86_64/i.test(ua) || /x86/i.test(ua) || /i686/i.test(ua) || /i386/i.test(ua)) {
            architecture = 'x86';
        }
    }

    if (browserName === 'unknown') {
        /* Feature-based overrides (most reliable for Safari/Opera) */
        const isOpera  = (!!window.opr && !!opr.addons) || !!window.opera || ua.indexOf(' OPR/') >= 0 || ua.indexOf(' OPT/') >= 0 || ua.indexOf(' Coast/') >= 0;
        const isSafari = /constructor/i.test(window.HTMLElement) || (function (p) { return p.toString() === "[object SafariRemoteNotification]"; })(!window['safari'] || (typeof safari !== 'undefined' && window['safari'].pushNotification)) || (ua.indexOf('Safari') > -1 && ua.indexOf('Chrome') === -1 && ua.indexOf('Chromium') === -1);
        const isFirefox = typeof InstallTrigger !== 'undefined' || ua.indexOf('Firefox') > -1;
        const isEdge = ua.indexOf('Edg/') > -1;
        const isBrave = !!navigator.brave && typeof navigator.brave.isBrave === 'function';
        const isVivaldi = ua.indexOf('Vivaldi') > -1;

        if (isBrave) {
            browserName = 'Brave';
            if (/Brave\/([\d.]+)/.test(ua)) browserVer = RegExp.$1;
        } else if (isVivaldi) {
            browserName = 'Vivaldi';
            if (/Vivaldi\/([\d.]+)/.test(ua)) browserVer = RegExp.$1;
        } else if (isOpera) {
            browserName = 'Opera';
            if (/OPR\/([\d.]+)/.test(ua)) browserVer = RegExp.$1;
            else if (/OPT\/([\d.]+)/.test(ua)) browserVer = RegExp.$1;
            else if (/Version\/([\d.]+)/.test(ua)) browserVer = RegExp.$1;
        } else if (isEdge) {
            browserName = 'Edge';
            if (/Edg\/([\d.]+)/.test(ua)) browserVer = RegExp.$1;
        } else if (isFirefox) {
            browserName = 'Firefox';
            if (/Firefox\/([\d.]+)/.test(ua)) browserVer = RegExp.$1;
        } else if (isSafari) {
            browserName = 'Safari';
            if (/Version\/([\d.]+)/.test(ua)) browserVer = RegExp.$1;
        } else if (/SamsungBrowser\/([\d.]+)/.test(ua)) {
            browserName = 'Samsung Internet';
            browserVer = RegExp.$1;
        } else if (/Chrome\/([\d.]+)/.test(ua)) {
            browserName = 'Chrome';
            browserVer = RegExp.$1;
        } else if (/CriOS\/([\d.]+)/.test(ua)) {
            /* Chrome on iOS */
            browserName = 'Chrome (iOS)';
            browserVer = RegExp.$1;
        } else if (/FxiOS\/([\d.]+)/.test(ua)) {
            /* Firefox on iOS */
            browserName = 'Firefox (iOS)';
            browserVer = RegExp.$1;
        }
    }

    /* ── 4. WASM Feature Detection ────────────────────────────────────── *
     * Detect hardware-accelerated WASM features that directly impact
     * ML-KEM throughput.  SIMD enables 128-bit vector NTT operations;
     * threads enable shared-memory parallelism via SharedArrayBuffer.
     * Results explain performance "clusters" across devices.              */
    const wasmFeatures = detectWasmFeatures();
    const timerPrecisionMs = measureTimerPrecision();
    const tabVisible = document.visibilityState === 'visible';
    const baselineMips = measureBaselineMips();

    /* ── 8. Lab Tagging ────────────────────────────────────────────────── *
     * Allows identifying controlled lab tests via ?env= URL parameter      */
    if (typeof window !== 'undefined' && window.location) {
        const urlParams = new URLSearchParams(window.location.search);
        const envTag = urlParams.get('env');
        if (envTag) {
            deviceModel = deviceModel === 'unknown' ? `[${envTag.toUpperCase()}]` : `[${envTag.toUpperCase()}] ${deviceModel}`;
        }
    }

    // Run actual SIMD throughput probe
    const simdProbeResult = await simdThroughputProbe();

    return {
        ramGiB:       ram,
        logicalCores: cores,
        platform,
        osName,
        osVersion,
        browserName,
        browserVersion: browserVer,
        deviceType,
        deviceModel:  deviceModel === 'unknown' ? null : deviceModel,
        userAgent: ua,  /* retained for audit/debug; NOT used as an identifier */
        architecture: architecture === 'unknown' ? null : architecture,
        wasmFeatures,
        simdVerified: simdProbeResult.simdVerified,
        timerPrecisionMs,
        tabVisible,
        baselineMips,
    };
}

/**
 * Reset the WASM module state so the next loadModule() call performs
 * a full cold instantiation (Step D — cold-start benchmark mode).
 * Safe to call between benchmark runs; no-op if module not yet loaded.
 */
export function resetModule() {
    Module = null;
    moduleLoadPromise = null;
    wasmInstantiationTimeMs = 0;
    if (typeof window !== 'undefined') {
        try {
            delete window.MLKEMModule;
        } catch (_) {
            window.MLKEMModule = undefined;
        }
    }
    if (typeof document !== 'undefined') {
        document.querySelectorAll('script[data-mlkem-wasm="true"]').forEach(s => s.remove());
    }
}

/**
 * Cold-start benchmark (Step D).
 *
 * Forces a full WASM re-instantiation, then runs one handshake.
 * Reports:
 *   - `wasmInstantiationMs` — time from script injection to heap ready
 *   - `totalHandshakeMs`   — one full key exchange cycle
 *   - `coldLatencyMs`      — sum of the two (total TLS cold-start cost)
 *
 * No warm-up is performed — that would defeat the measurement purpose.
 *
 * @param {string} wasmUrl — path to mlkem768.js (default: './dist/mlkem768.js').
 * @returns {Promise<object>} Cold-start result object.
 */
export async function runColdBenchmark(wasmUrl = './dist/mlkem768.js') {
    resetModule();
    const visTracker = trackTabVisibility();
    try {
        const hw = await getHardwareMeta();
        await loadModule(wasmUrl);
        const result = await runHandshake();
        hw.tabVisible = hw.tabVisible && visTracker.isVisible();
        const coldLatencyMs = +(result.timing.wasmInstantiationMs + result.timing.totalHandshakeMs).toFixed(3);
        return {
            benchmarkMode: 'cold',
            hardware: hw,
            runs: 1,
            warmupIterations: 0,
            warmupDurationMs: 0,
            keysMatch: result.keysMatch,
            aeadMatch: result.aeadMatch,
            timing: result.timing,
            iterations: [result.timing],
            coldLatencyMs,
            sizes: result.sizes
        };
    } finally {
        visTracker.stop();
    }
}


export async function runHandshake() {
    const hasX25519 = await checkX25519Support();
    if (!hasX25519) {
        throw new Error('X25519 is not supported; hybrid benchmark cannot run');
    }

    let wasmInstantiationMs = 0;
    let mallocMs = 0;
    let mlkemKeyGenMs = 0;
    let mlkemEncapsMs = 0;
    let mlkemDecapsMs = 0;
    let boundaryMs = 0;
    let x25519KeyGenMs = 0;
    let x25519DeriveMs = 0;
    let hkdfMs = 0;
    let aesGcmEncryptMs = 0;
    let aesGcmDecryptMs = 0;
    let clientHandshakeMs = 0;
    let serverHandshakeMs = 0;

    // Consume wasmInstantiationTimeMs once so subsequent warm-start handshakes report 0
    wasmInstantiationMs = wasmInstantiationTimeMs;
    wasmInstantiationTimeMs = 0;

    let aliceSk = null;
    let ssEnc = null;
    let ssDec = null;
    let aliceXSS = new Uint8Array(32);
    let bobXSS = new Uint8Array(32);
    let aliceKey = null;
    let bobKey = null;

    const tHandshakeStart = performance.now();

    try {
        /* --- Client (Alice): ML-KEM KeyGen --- */
        let alicePkPtr = 0;
        let aliceSkPtr = 0;
        let alicePk;
        try {
            const tMalloc0 = performance.now();
            alicePkPtr = _malloc(MLKEM_PUBLICKEYBYTES);
            aliceSkPtr = _malloc(MLKEM_SECRETKEYBYTES);
            const keyGenMalloc = performance.now() - tMalloc0;
            mallocMs += keyGenMalloc;
            clientHandshakeMs += keyGenMalloc;

            const tKeyGen0 = performance.now();
            const retKeyGen = Module.ccall('mlkem_keypair', 'number', ['number', 'number'], [alicePkPtr, aliceSkPtr]);
            if (retKeyGen !== 0) throw new Error('mlkem_keypair failed: ' + retKeyGen);
            const keyGenExec = performance.now() - tKeyGen0;
            mlkemKeyGenMs += keyGenExec;
            clientHandshakeMs += keyGenExec;

            const tBound0 = performance.now();
            alicePk = heapRead(alicePkPtr, MLKEM_PUBLICKEYBYTES);
            aliceSk = heapRead(aliceSkPtr, MLKEM_SECRETKEYBYTES);
            _zeroize(aliceSkPtr, MLKEM_SECRETKEYBYTES);
            _free(aliceSkPtr); aliceSkPtr = 0;
            _free(alicePkPtr); alicePkPtr = 0;
            const keyGenBound = performance.now() - tBound0;
            boundaryMs += keyGenBound;
            clientHandshakeMs += keyGenBound;
        } finally {
            if (aliceSkPtr) { _zeroize(aliceSkPtr, MLKEM_SECRETKEYBYTES); _free(aliceSkPtr); }
            if (alicePkPtr) { _free(alicePkPtr); }
        }

        /* --- X25519 Key Generation (timed per peer) --- */
        const tAliceXKeyGen0 = performance.now();
        const aliceX25519 = await x25519KeyGen();
        const aliceXKeyGen = performance.now() - tAliceXKeyGen0;
        clientHandshakeMs += aliceXKeyGen;

        const tBobXKeyGen0 = performance.now();
        const bobX25519 = await x25519KeyGen();
        const bobXKeyGen = performance.now() - tBobXKeyGen0;
        serverHandshakeMs += bobXKeyGen;
        x25519KeyGenMs += aliceXKeyGen + bobXKeyGen;

        /* --- Server (Bob): ML-KEM Encapsulation --- */
        let ctPtr = 0;
        let ssEncPtr = 0;
        let pkPtr = 0;
        let ct;
        try {
            const tMalloc1 = performance.now();
            validateMlkemEncapsulationKey(alicePk);
            ctPtr = _malloc(MLKEM_CIPHERTEXTBYTES);
            ssEncPtr = _malloc(MLKEM_SSBYTES);
            pkPtr = _malloc(MLKEM_PUBLICKEYBYTES);
            heapWrite(alicePk, pkPtr, MLKEM_PUBLICKEYBYTES);
            const encapsMalloc = performance.now() - tMalloc1;
            mallocMs += encapsMalloc;
            serverHandshakeMs += encapsMalloc;

            const tEncaps0 = performance.now();
            const retEnc = Module.ccall('mlkem_enc', 'number', ['number', 'number', 'number'], [ctPtr, ssEncPtr, pkPtr]);
            if (retEnc !== 0) throw new Error('mlkem_enc failed: ' + retEnc);
            const encapsExec = performance.now() - tEncaps0;
            mlkemEncapsMs += encapsExec;
            serverHandshakeMs += encapsExec;

            const tBound1 = performance.now();
            ct = heapRead(ctPtr, MLKEM_CIPHERTEXTBYTES);
            ssEnc = heapRead(ssEncPtr, MLKEM_SSBYTES);
            _zeroize(ssEncPtr, MLKEM_SSBYTES);
            _zeroize(pkPtr, MLKEM_PUBLICKEYBYTES);
            _free(ctPtr); ctPtr = 0;
            _free(ssEncPtr); ssEncPtr = 0;
            _free(pkPtr); pkPtr = 0;
            const encapsBound = performance.now() - tBound1;
            boundaryMs += encapsBound;
            serverHandshakeMs += encapsBound;
        } finally {
            if (ssEncPtr) { _zeroize(ssEncPtr, MLKEM_SSBYTES); _free(ssEncPtr); }
            if (pkPtr) { _zeroize(pkPtr, MLKEM_PUBLICKEYBYTES); _free(pkPtr); }
            if (ctPtr) { _free(ctPtr); }
        }

        /* --- Client (Alice): ML-KEM Decapsulation --- */
        let ssDecPtr = 0;
        let ctDecPtr = 0;
        let skDecPtr = 0;
        try {
            const tMalloc2 = performance.now();
            ssDecPtr = _malloc(MLKEM_SSBYTES);
            ctDecPtr = _malloc(MLKEM_CIPHERTEXTBYTES);
            skDecPtr = _malloc(MLKEM_SECRETKEYBYTES);
            heapWrite(ct, ctDecPtr, MLKEM_CIPHERTEXTBYTES);
            heapWrite(aliceSk, skDecPtr, MLKEM_SECRETKEYBYTES);
            _validateDecapsulationKeyOnHeap(skDecPtr);
            const decapsMalloc = performance.now() - tMalloc2;
            mallocMs += decapsMalloc;
            clientHandshakeMs += decapsMalloc;

            const tDecaps0 = performance.now();
            const retDec = Module.ccall('mlkem_dec', 'number', ['number', 'number', 'number'], [ssDecPtr, ctDecPtr, skDecPtr]);
            if (retDec !== 0) throw new Error('mlkem_dec failed: ' + retDec);
            const decapsExec = performance.now() - tDecaps0;
            mlkemDecapsMs += decapsExec;
            clientHandshakeMs += decapsExec;

            const tBound2 = performance.now();
            ssDec = heapRead(ssDecPtr, MLKEM_SSBYTES);
            _zeroize(ssDecPtr, MLKEM_SSBYTES);
            _zeroize(skDecPtr, MLKEM_SECRETKEYBYTES);
            _free(ssDecPtr); ssDecPtr = 0;
            _free(ctDecPtr); ctDecPtr = 0;
            _free(skDecPtr); skDecPtr = 0;
            const decapsBound = performance.now() - tBound2;
            boundaryMs += decapsBound;
            clientHandshakeMs += decapsBound;
        } finally {
            if (ssDecPtr) { _zeroize(ssDecPtr, MLKEM_SSBYTES); _free(ssDecPtr); }
            if (skDecPtr) { _zeroize(skDecPtr, MLKEM_SECRETKEYBYTES); _free(skDecPtr); }
            if (ctDecPtr) { _free(ctDecPtr); }
        }

        /* --- X25519 Shared Secret Derivation (timed per peer) --- */
        const tAliceXDerive0 = performance.now();
        aliceXSS = await x25519Derive(aliceX25519.privateKey, bobX25519.publicKey);
        const aliceXDerive = performance.now() - tAliceXDerive0;
        clientHandshakeMs += aliceXDerive;

        const tBobXDerive0 = performance.now();
        bobXSS = await x25519Derive(bobX25519.privateKey, aliceX25519.publicKey);
        const bobXDerive = performance.now() - tBobXDerive0;
        serverHandshakeMs += bobXDerive;
        x25519DeriveMs += aliceXDerive + bobXDerive;
        const x25519ExchangeMs = x25519DeriveMs; // For backward compatibility

        /* --- Hybrid Key Derivation (timed per peer) --- */
        const tAliceKdf0 = performance.now();
        aliceKey = await deriveSessionKey(ssDec, aliceXSS);
        const aliceKdf = performance.now() - tAliceKdf0;
        clientHandshakeMs += aliceKdf;

        const tBobKdf0 = performance.now();
        bobKey = await deriveSessionKey(ssEnc, bobXSS);
        const bobKdf = performance.now() - tBobKdf0;
        serverHandshakeMs += bobKdf;
        hkdfMs += aliceKdf + bobKdf;

        const keyExchangeOnlyMs = clientHandshakeMs + serverHandshakeMs;

        /* Verify key agreement */
        const keysMatch = (aliceKey.length === bobKey.length) && aliceKey.every((v, i) => v === bobKey[i]);

        /* AES-GCM round-trip benchmark */
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const plaintext = crypto.getRandomValues(new Uint8Array(1024));

        const tAesEnc0 = performance.now();
        const ciphertext = await aesGcmEncrypt(aliceKey, plaintext, iv);
        aesGcmEncryptMs += (performance.now() - tAesEnc0);

        const tAesDec0 = performance.now();
        const decrypted = await aesGcmDecrypt(bobKey, ciphertext, iv);
        aesGcmDecryptMs += (performance.now() - tAesDec0);

        const aeadMatch = (decrypted.length === plaintext.length) && decrypted.every((v, i) => v === plaintext[i]);

        const tHandshakeEnd = performance.now();
        const totalHandshakeMs = tHandshakeEnd - tHandshakeStart;

        return {
            keysMatch,
            aeadMatch,
            timing: {
                wasmInstantiationMs: +wasmInstantiationMs.toFixed(3),
                mallocMs: +mallocMs.toFixed(3),
                mlkemKeyGenMs: +mlkemKeyGenMs.toFixed(3),
                mlkemEncapsMs: +mlkemEncapsMs.toFixed(3),
                mlkemDecapsMs: +mlkemDecapsMs.toFixed(3),
                boundaryMs: +boundaryMs.toFixed(3),
                x25519KeyGenMs: +x25519KeyGenMs.toFixed(3),
                x25519DeriveMs: +x25519DeriveMs.toFixed(3),
                x25519ExchangeMs: +x25519ExchangeMs.toFixed(3), // backward compatibility
                hkdfMs: +hkdfMs.toFixed(3),
                aesGcmEncryptMs: +aesGcmEncryptMs.toFixed(3),
                aesGcmDecryptMs: +aesGcmDecryptMs.toFixed(3),
                clientHandshakeMs: +clientHandshakeMs.toFixed(3),
                serverHandshakeMs: +serverHandshakeMs.toFixed(3),
                keyExchangeOnlyMs: +keyExchangeOnlyMs.toFixed(3),
                totalHandshakeMs: +totalHandshakeMs.toFixed(3)
            },
            sizes: {
                mlkemPublicKeyBytes: MLKEM_PUBLICKEYBYTES,
                mlkemSecretKeyBytes: MLKEM_SECRETKEYBYTES,
                mlkemCiphertextBytes: MLKEM_CIPHERTEXTBYTES,
                mlkemSharedSecretBytes: MLKEM_SSBYTES,
                sessionKeyBytes: 32,
                aesCiphertextBytes: ciphertext.length
            }
        };
    } finally {
        /* Zeroize JS-accessible secrets even if an error is thrown.
         * X25519 private keys are CryptoKey handles managed by Web Crypto. */
        aliceSk?.fill(0);
        ssEnc?.fill(0);
        ssDec?.fill(0);
        aliceXSS?.fill(0); bobXSS?.fill(0);
        aliceKey?.fill(0); bobKey?.fill(0);
    }
}

export async function runBenchmarkN(n = 50) {
    if (n < 1) throw new Error('n must be >= 1');

    const visTracker = trackTabVisibility();
    try {
        const hw = await getHardwareMeta();

        /* ── Step C: Time-based warm-up ─────────────────────────────────────── */
        const warmupInfo = await timeBasedWarmup(runHandshake);

        /* ── Timed phase ──────────────────────────────────────────────────── */
        const results = [];
        for (let i = 0; i < n; i++) {
            results.push(await runHandshake());
        }

        hw.tabVisible = hw.tabVisible && visTracker.isVisible();
        const timing = summarizeTimingResults(results);

        /* ── Step B (partial): Per-iteration raw timing vectors ─────────────── *
         * Full 12-phase vector per iteration. Enables distribution fitting,
         * outlier detection, and drift analysis in post-hoc analysis.          */
        const iterations = results.map(r => r.timing);

        return {
            benchmarkMode: 'warm',
            hardware: hw,
            runs: n,
            warmupMode: 'time-based',
            warmupIterations: warmupInfo.iters,
            warmupDurationMs: warmupInfo.durationMs,
            keysMatch: results.every(r => r.keysMatch),
            aeadMatch: results.every(r => r.aeadMatch),
            timing,
            iterations,   // Step B: raw per-iteration 12-phase timing vectors
            sizes: results[0].sizes
        };
    } finally {
        visTracker.stop();
    }
}

/**
 * Runtime self-test: performs a full keygen → encaps → decaps round-trip
 * and verifies shared-secret agreement. Returns a structured report.
 *
 * This serves as a KAT-like sanity check that the FIPS 203 implementation
 * is producing correct output, not just correct-length output. Call before
 * benchmarking to give reviewers confidence in cryptographic correctness.
 */
export async function selfTest() {
    const kp = await mlkemKeyGen();

    /* Verify byte lengths match FIPS 203 ML-KEM-768 exactly */
    const checks = [
        { name: 'pk length',  actual: kp.pk.length,  expected: MLKEM_PUBLICKEYBYTES },
        { name: 'sk length',  actual: kp.sk.length,  expected: MLKEM_SECRETKEYBYTES },
    ];

    const enc = await mlkemEncaps(kp.pk);
    checks.push(
        { name: 'ct length',  actual: enc.ct.length,  expected: MLKEM_CIPHERTEXTBYTES },
        { name: 'ss length',  actual: enc.ss.length,  expected: MLKEM_SSBYTES },
    );

    const dec = await mlkemDecaps(enc.ct, kp.sk);
    checks.push(
        { name: 'dec ss length', actual: dec.ss.length, expected: MLKEM_SSBYTES },
    );

    /* Shared-secret agreement */
    const ssMatch = enc.ss.length === dec.ss.length &&
                    enc.ss.every((v, i) => v === dec.ss[i]);
    checks.push({ name: 'shared secret agreement', actual: ssMatch, expected: true });

    /* Hybrid round-trip */
    const aliceX = await x25519KeyGen();
    const bobX   = await x25519KeyGen();
    const aliceXSS = await x25519Derive(aliceX.privateKey, bobX.publicKey);
    const bobXSS   = await x25519Derive(bobX.privateKey,   aliceX.publicKey);
    const aliceKey  = await deriveSessionKey(enc.ss,  aliceXSS);
    const bobKey    = await deriveSessionKey(dec.ss, bobXSS);
    const hybridMatch = aliceKey.every((v, i) => v === bobKey[i]);
    checks.push({ name: 'hybrid key agreement', actual: hybridMatch, expected: true });

    /* AES-256-GCM round-trip integrity */
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const pt = crypto.getRandomValues(new Uint8Array(64));
    const ctAead = await aesGcmEncrypt(aliceKey, pt, iv);
    const decAead = await aesGcmDecrypt(bobKey, ctAead, iv);
    const aeadMatch = decAead.length === pt.length && decAead.every((v, i) => v === pt[i]);
    checks.push({ name: 'AES-256-GCM round-trip integrity', actual: aeadMatch, expected: true });

    /* Zeroize */
    kp.sk.fill(0); enc.ss.fill(0); dec.ss.fill(0);
    aliceXSS.fill(0); bobXSS.fill(0); aliceKey.fill(0); bobKey.fill(0);

    const allPassed = checks.every(c => c.actual === c.expected);
    return { passed: allPassed, checks };
}

/**
 * Verify constant-time behavior of the Fujisaki-Okamoto rejection path.
 *
 * Corrupts one byte of a valid ciphertext, then compares decapsulation
 * timing of the valid vs. corrupted ciphertext over N trials.  If the
 * implementation is constant-time, the mean timings should be statistically
 * indistinguishable (small |Δ| relative to σ).
 *
 * Returns the timing statistics for both paths and the t-statistic.
 * A |t| < 2.0 (at N≥30) indicates no statistically significant timing
 * difference at the 95% confidence level.
 *
 * @param {number} n — iterations per path (default 100).
 */
export async function verifyConstantTimeRejection(n = 100) {
    const kp  = await mlkemKeyGen();
    const enc = await mlkemEncaps(kp.pk);

    /* Create a corrupted ciphertext (flip one bit in byte 0) */
    const ctBad = new Uint8Array(enc.ct);
    ctBad[0] ^= 0x01;

    const warmup = 5;

    /* Warm-up */
    for (let i = 0; i < warmup; i++) {
        await mlkemDecaps(enc.ct, kp.sk);
        await mlkemDecaps(ctBad,  kp.sk);
    }

    /* Timed runs — interleave valid/invalid to avoid ordering bias */
    const validTimes   = [];
    const invalidTimes = [];
    for (let i = 0; i < n; i++) {
        const dv = await mlkemDecaps(enc.ct, kp.sk);
        validTimes.push(dv.timeMs);

        const di = await mlkemDecaps(ctBad,  kp.sk);
        invalidTimes.push(di.timeMs);
    }

    const mean   = arr => arr.reduce((a, b) => a + b, 0) / arr.length;
    const stdDev = arr => {
        if (arr.length < 2) return 0;
        const m = mean(arr);
        return Math.sqrt(arr.map(x => (x - m) ** 2).reduce((a, b) => a + b, 0) / (arr.length - 1));
    };

    const mV = mean(validTimes),   sV = stdDev(validTimes);
    const mI = mean(invalidTimes), sI = stdDev(invalidTimes);

    /* Welch's t-test (unequal variance) */
    const se = Math.sqrt((sV ** 2) / n + (sI ** 2) / n);
    const t  = se > 0 ? (mV - mI) / se : 0;

    /* Zeroize */
    kp.sk.fill(0); enc.ss.fill(0);

    return {
        validPath:   { mean: +mV.toFixed(4), stdDev: +sV.toFixed(4), n },
        invalidPath: { mean: +mI.toFixed(4), stdDev: +sI.toFixed(4), n },
        tStatistic:  +t.toFixed(4),
        constantTime: Math.abs(t) < 2.0,
        interpretation: Math.abs(t) < 2.0
            ? 'No statistically significant timing difference (p > 0.05). FO rejection path appears constant-time.'
            : 'WARNING: Timing difference detected (|t| >= 2.0). Investigate potential side-channel leakage.'
    };
}

export async function runSustainedBenchmark(durationMs = 5000) {
    if (!Module) {
        throw new Error('WASM module not initialized. Call loadModule() first.');
    }

    const visTracker = trackTabVisibility();
    try {
        const hw = await getHardwareMeta();
        const iterations = [];
        const startTime = performance.now();
        let iterCount = 0;

        // Run handshakes until duration is exhausted
        while (performance.now() - startTime < durationMs) {
            const tStart = performance.now();
            const result = await runHandshake();
            const tEnd = performance.now();
            const duration = tEnd - tStart;

            iterations.push({
                iteration: iterCount,
                totalHandshakeMs: result.timing.totalHandshakeMs,
                elapsedMs: tEnd - startTime,
                duration
            });
            iterCount++;
        }

        hw.tabVisible = hw.tabVisible && visTracker.isVisible();
        const stats = computeSustainedStats(iterations);

        return {
            benchmarkMode: 'sustained',
            hardware: hw,
            iterationCount: iterCount,
            durationMs: +(performance.now() - startTime).toFixed(0),
            ...stats,
            rawIterations: iterations,
        };
    } finally {
        visTracker.stop();
    }
}
