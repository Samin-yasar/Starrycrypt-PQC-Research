/**
 * ML-KEM-768 (FIPS 203) Pure JS Hybrid Wrapper
 * Uses vendored @noble/post-quantum@0.6.1 for pure JS ML-KEM.
 */
import { ml_kem768 } from '../assets/js/noble-ml-kem-0.6.1.js';
import {
    detectWasmFeatures,
    measureTimerPrecision,
    measureBaselineMips,
    timeBasedWarmup,
    summarizeTimingResults,
    computeSustainedStats,
    trackTabVisibility
} from './benchmark-utils.js';

const MLKEM_PUBLICKEYBYTES = 1184;
const MLKEM_SECRETKEYBYTES = 2400;
const MLKEM_CIPHERTEXTBYTES = 1088;
const MLKEM_SSBYTES = 32;

/** Load the module. No-op for pure JS since it's an ES import. */
export async function loadModule() { return true; }

export async function mlkemKeyGen() {
    const t0 = performance.now();
    const keys = ml_kem768.keygen();
    const t1 = performance.now();
    return { pk: keys.publicKey, sk: keys.secretKey, timeMs: t1 - t0 };
}

export async function mlkemEncaps(pk) {
    if (pk.length !== MLKEM_PUBLICKEYBYTES) throw new Error('Bad pk length');
    const t0 = performance.now();
    const res = ml_kem768.encapsulate(pk);
    const t1 = performance.now();
    return { ct: res.cipherText, ss: res.sharedSecret, timeMs: t1 - t0 };
}

export async function mlkemDecaps(ct, sk) {
    if (ct.length !== MLKEM_CIPHERTEXTBYTES) throw new Error('Bad ct length');
    if (sk.length !== MLKEM_SECRETKEYBYTES) throw new Error('Bad sk length');
    const t0 = performance.now();
    const ss = ml_kem768.decapsulate(ct, sk);
    const t1 = performance.now();
    return { ss, timeMs: t1 - t0 };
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

/* --- Same Web Crypto logic below as WASM version --- */

export async function x25519KeyGen() {
    const kp = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
    const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    return { publicKey: pub, privateKey: kp.privateKey };
}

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

export async function aesGcmEncrypt(key, plaintext, iv) {
    const cryptoKey = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, cryptoKey, plaintext);
    return new Uint8Array(ciphertext);
}

export async function aesGcmDecrypt(key, ciphertext, iv) {
    const cryptoKey = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, cryptoKey, ciphertext);
    return new Uint8Array(plaintext);
}

export async function deriveSessionKey(mlkemSS, x25519SS, context = new TextEncoder().encode('Starrycrypt-PQC v1 | X25519MLKEM768 | AES-256-GCM')) {
    if (mlkemSS.length !== 32 || x25519SS.length !== 32) throw new Error('Bad SS lengths');
    const combined = new Uint8Array(64);
    combined.set(mlkemSS, 0);
    combined.set(x25519SS, 32);
    const salt = new Uint8Array(0);
    const key = await hkdfSha256(combined, salt, context, 32);
    combined.fill(0);
    return key;
}

/**
 * Gather structured, non-identifiable device metadata for reproducible benchmarking.
 *
 * Mirror of mlkem768-wrapper.js getHardwareMeta — kept inline to avoid
 * cross-module import issues with the pure-JS benchmark page.
 *
 * Probes:
 *   1. UA Client Hints API (Chromium ≥89)
 *   2. UA string regex fallback
 *   3. WASM feature detection (SIMD, threads, bulk-memory, relaxed-SIMD)
 *   4. Timer precision (Spectre/Meltdown jitter detection)
 *   5. Tab visibility state (background-tab throttling flag)
 *   6. Baseline throughput (JS-MIPS normalization factor)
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

    // Pure-JS has no WASM SIMD, so probe returns n/a classification
    const simdProbeResult = await _simdThroughputProbe();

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
        userAgent: ua,
        architecture: architecture === 'unknown' ? null : architecture,
        wasmFeatures,
        simdVerified: simdProbeResult.simdVerified,
        timerPrecisionMs,
        tabVisible,
        baselineMips,
    };
}

export function resetModule() { /* pure-JS: no persistent module state */ }

/**
 * Cold-start benchmark (Step D) — pure-JS variant.
 *
 * Since @noble/post-quantum is a static ESM import there is no
 * re-instantiation cost. Cold mode runs a single handshake without
 * any warm-up, matching the semantics of the WASM cold-start.
 * `wasmInstantiationMs` is always 0 in this implementation.
 *
 * @returns {Promise<object>} Cold-start result object.
 */
export async function runColdBenchmark() {
    const visTracker = trackTabVisibility();
    try {
        const hw = await getHardwareMeta();
        const result = await runHandshake();
        hw.tabVisible = hw.tabVisible && visTracker.isVisible();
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
            coldLatencyMs: +result.timing.totalHandshakeMs.toFixed(3),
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

    let aliceSk = null;
    let ssEnc = null;
    let ssDec = null;
    let aliceXSS = new Uint8Array(32);
    let bobXSS = new Uint8Array(32);
    let aliceKey = null;
    let bobKey = null;

    const tHandshakeStart = performance.now();

    try {
        /* --- Client (Alice): ML-KEM KeyGen (synchronous, matching WASM ccall) --- */
        const tKeyGen0 = performance.now();
        const aliceMlkem = ml_kem768.keygen();
        const keyGenExec = performance.now() - tKeyGen0;
        mlkemKeyGenMs += keyGenExec;
        clientHandshakeMs += keyGenExec;
        aliceSk = aliceMlkem.secretKey;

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

        /* --- Server (Bob): ML-KEM Encapsulation (synchronous, matching WASM ccall) --- */
        const tEncaps0 = performance.now();
        const aliceEnc = ml_kem768.encapsulate(aliceMlkem.publicKey);
        const encapsExec = performance.now() - tEncaps0;
        mlkemEncapsMs += encapsExec;
        serverHandshakeMs += encapsExec;
        ssEnc = aliceEnc.sharedSecret;

        /* --- Client (Alice): ML-KEM Decapsulation (synchronous, matching WASM ccall) --- */
        const tDecaps0 = performance.now();
        ssDec = ml_kem768.decapsulate(aliceEnc.cipherText, aliceSk);
        const decapsExec = performance.now() - tDecaps0;
        mlkemDecapsMs += decapsExec;
        clientHandshakeMs += decapsExec;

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
        /* Zeroize JS-accessible secrets even if an error is thrown. */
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
 * Phase 4, Step F — Runtime SIMD Throughput Probe (Pure JS version)
 *
 * For pure-JS implementation, SIMD is not applicable; this returns a no-op result.
 * The function exists to provide a uniform interface across both implementations.
 *
 * @returns {Promise<object>} SIMD probe results (all zero/N/A for pure-JS)
 */
async function _simdThroughputProbe() {
    return {
        simdSpeedupRatio: 1.0,
        simdVerified: 'n/a',
        simdTimingMs: 0,
        scalarTimingMs: 0,
        note: 'Pure-JS implementation does not use SIMD'
    };
}

/**
 * Phase 4, Step E — Sustained-Load Thermal Throttling Benchmark (Pure JS version)
 *
 * Runs continuous handshakes for a configurable duration to measure thermal degradation.
 * Computes linear regression slope to detect performance drift over time.
 * Pure-JS version mirrors WASM version for API compatibility.
 *
 * @param {number} durationMs — benchmark duration (default 5000 ms)
 * @returns {Promise<object>} Sustained load results: { thermalSlopeMsPerSec, p10Latency, p90Latency, latencyDrift, iterationCount }
 */
export async function runSustainedBenchmark(durationMs = 5000) {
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
