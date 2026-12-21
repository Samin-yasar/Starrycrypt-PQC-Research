import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function createLinkedModule(relPath, stubs = {}, cache = new Map()) {
    if (cache.has(relPath)) return cache.get(relPath);
    const absPath = path.join(ROOT, relPath);
    const code = fs.readFileSync(absPath, 'utf8');
    const mod = new vm.SourceTextModule(code, { identifier: absPath });
    cache.set(relPath, mod);
    await mod.link(async (specifier) => {
        if (stubs[specifier]) {
            if (cache.has(specifier)) return cache.get(specifier);
            const stubMod = new vm.SourceTextModule(stubs[specifier], { identifier: specifier });
            cache.set(specifier, stubMod);
            await stubMod.link(() => { throw new Error(`Unexpected import in stub: ${specifier}`); });
            return stubMod;
        }
        const resolved = path.resolve(path.dirname(absPath), specifier);
        const rel = path.relative(ROOT, resolved);
        return createLinkedModule(rel, stubs, cache);
    });
    return mod;
}

async function loadEsmInVm(relPath, stubs = {}) {
    const mod = await createLinkedModule(relPath, stubs);
    await mod.evaluate();
    return mod.namespace;
}

test('All JS modules parse cleanly as ES modules', async () => {
    const files = [
        'src/js/benchmark-utils.js',
        'src/assets/js/noble-ml-kem-0.6.1.js',
        'src/js/mlkem768-wrapper.js',
        'src/js/purejs-wrapper.js',
        'src/js/telemetry.js',
    ];
    for (const f of files) {
        const code = fs.readFileSync(path.join(ROOT, f), 'utf8');
        const mod = new vm.SourceTextModule(code, { identifier: f });
        assert.ok(mod, `${f} should parse as an ES module`);
    }
});

test('mlkem768-wrapper and purejs-wrapper export matching public API', async () => {
    const wasmApi = await loadEsmInVm('src/js/mlkem768-wrapper.js');
    const pureApi = await loadEsmInVm('src/js/purejs-wrapper.js');

    const sharedExports = [
        'loadModule',
        'resetModule',
        'mlkemKeyGen',
        'mlkemEncaps',
        'mlkemDecaps',
        'getHardwareMeta',
        'runColdBenchmark',
        'runHandshake',
        'runBenchmarkN',
        'runSustainedBenchmark',
    ];
    for (const name of sharedExports) {
        assert.equal(typeof wasmApi[name], 'function', `WASM wrapper missing ${name}`);
        assert.equal(typeof pureApi[name], 'function', `Pure-JS wrapper missing ${name}`);
    }
    assert.equal(typeof wasmApi.selfTest, 'function', 'WASM wrapper missing selfTest');
});

test('resetModule() clears window.MLKEMModule and removes tagged script elements', async () => {
    let removedWasm = 0;
    let removedOther = 0;
    globalThis.window = { MLKEMModule: () => {} };
    globalThis.document = {
        querySelectorAll(selector) {
            assert.equal(selector, 'script[data-mlkem-wasm="true"]');
            return [{ remove() { removedWasm++; } }];
        },
    };

    try {
        const wasmApi = await loadEsmInVm('src/js/mlkem768-wrapper.js');
        wasmApi.resetModule();
        assert.equal(globalThis.window.MLKEMModule, undefined);
        assert.equal(removedWasm, 1);
        assert.equal(removedOther, 0);
    } finally {
        delete globalThis.window;
        delete globalThis.document;
    }
});

test('measureTimerPrecision() handles fine, 1ms-clamped, and frozen timers', async () => {
    const utils = await loadEsmInVm('src/js/benchmark-utils.js');

    // Fine-grained timer (~0.005 ms)
    let tFine = 0;
    const fineVal = utils.measureTimerPrecision({ now: () => (tFine += 0.005) });
    assert.equal(fineVal, 0.005);

    // 1 ms clamped timer (requires >100k loop fallback)
    let calls = 0;
    const clampedVal = utils.measureTimerPrecision({ now: () => Math.floor(calls++ / 200000) });
    assert.equal(clampedVal, 1);

    // Frozen timer (must terminate cleanly and return null)
    const frozenVal = utils.measureTimerPrecision({ now: () => 42 });
    assert.equal(frozenVal, null);
});

test('computeCI(), summarizeTimingResults(), and computeSustainedStats() invariants', async () => {
    const utils = await loadEsmInVm('src/js/benchmark-utils.js');

    assert.deepEqual(utils.computeCI([1]), { ciLo: null, ciHi: null, ciMethod: 'n/a' });
    assert.equal(utils.computeCI([1, 2, 3, 4, 5]).ciMethod, 'bootstrap');
    assert.equal(utils.computeCI(Array.from({ length: 30 }, (_, i) => i + 1)).ciMethod, 't-interval');

    const phases = [
        'wasmInstantiationMs', 'mallocMs', 'mlkemKeyGenMs', 'mlkemEncapsMs',
        'mlkemDecapsMs', 'boundaryMs', 'x25519KeyGenMs', 'x25519DeriveMs',
        'hkdfMs', 'aesGcmEncryptMs', 'aesGcmDecryptMs', 'totalHandshakeMs',
    ];
    const sampleResults = Array.from({ length: 5 }, (_, idx) => ({
        timing: Object.fromEntries(phases.map(p => [p, p === 'totalHandshakeMs' ? 2 + idx * 0.1 : 0.1])),
    }));
    const summary = utils.summarizeTimingResults(sampleResults);
    assert.deepEqual(Object.keys(summary), phases);
    assert.equal(summary.totalHandshakeMs.mean, 2.2);

    assert.equal(utils.computeSustainedStats([]).thermalSlopeMsPerSec, 0);
    assert.equal(utils.computeSustainedStats([{ totalHandshakeMs: 2.0, elapsedMs: 10 }]).thermalSlopeMsPerSec, 0);
});

test('timeBasedWarmup() executes at least MIN_ITERS=10 iterations', async () => {
    const utils = await loadEsmInVm('src/js/benchmark-utils.js');
    let count = 0;
    const info = await utils.timeBasedWarmup(async () => { count++; });
    assert.ok(count >= 10, `expected >= 10 warmup iterations, got ${count}`);
    assert.equal(info.iters, count);
});

test('trackTabVisibility() flags mid-run visibility loss and cleans up listener', async () => {
    const listeners = new Map();
    const doc = {
        visibilityState: 'visible',
        addEventListener(evt, fn) { listeners.set(evt, fn); },
        removeEventListener(evt, fn) {
            if (listeners.get(evt) === fn) listeners.delete(evt);
        },
    };
    globalThis.document = doc;
    try {
        const utils = await loadEsmInVm('src/js/benchmark-utils.js');
        const tracker = utils.trackTabVisibility();
        assert.equal(tracker.isVisible(), true);

        // Simulate user switching away and back mid-benchmark
        doc.visibilityState = 'hidden';
        listeners.get('visibilitychange')();
        doc.visibilityState = 'visible';

        assert.equal(tracker.isVisible(), false, 'mid-run hide must remain flagged');
        tracker.stop();
        assert.equal(listeners.size, 0, 'stop() must remove visibilitychange listener');
    } finally {
        delete globalThis.document;
    }
});

test('WASM RNG fallback uses valid JavaScript undefined guards', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/wasm/randombytes.c'), 'utf8');
    assert.doesNotMatch(source, /!=\s+=/);
    for (const globalName of ['globalThis', 'self', 'window']) {
        assert.ok(
            source.includes(`typeof ${globalName} !== 'undefined'`),
            `Missing strict undefined guard for ${globalName}`,
        );
    }
});

test('API reference matches benchmark and upload exports', () => {
    const docs = fs.readFileSync(path.join(ROOT, 'docs/API_REFERENCE.md'), 'utf8');
    assert.match(docs, /runBenchmarkN\(n = 50\)/);
    assert.doesNotMatch(docs, /runBenchmarkN\([^)\n]*,\s*['"](?:warm|cold|sustained)['"]/);
    assert.match(docs, /runColdBenchmark\(\)/);
    assert.match(docs, /uploadBenchmarkV3\(implementation, result\)/);
    assert.doesNotMatch(docs, /computeStats\(iterations\)/);
});

test('benchmark metadata is rendered as text, not interpreted as HTML', () => {
    for (const relPath of ['run/index.html', 'run/pure-js.html']) {
        const html = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
        const addKVSource = html.match(/function addKV\(container, k, v\) \{[\s\S]*?\n    \}/)?.[0];
        assert.ok(addKVSource, `${relPath} should define addKV`);

        const makeElement = () => ({
            children: [],
            append(...nodes) { this.children.push(...nodes); },
            appendChild(node) { this.children.push(node); },
            set textContent(value) { this._textContent = value; },
            get textContent() { return this._textContent; },
        });
        const document = { createElement: makeElement };
        const container = { children: [], appendChild(node) { this.children.push(node); } };
        const addKV = vm.runInNewContext(`(${addKVSource})`, { document, Node: class {} });
        const hostileValue = '<img src=x onerror=alert(1)>';

        addKV(container, hostileValue, hostileValue);

        assert.equal(container.children[0].children[0].textContent, hostileValue);
        assert.equal(container.children[0].children[1].textContent, hostileValue);
    }
});

test('runHandshake refuses to report a hybrid result without X25519 support', async () => {
    const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: { subtle: { async generateKey() { throw new Error('unsupported'); } } },
    });

    try {
        const wasmApi = await loadEsmInVm('src/js/mlkem768-wrapper.js');
        const pureApi = await loadEsmInVm('src/js/purejs-wrapper.js');
        await assert.rejects(wasmApi.runHandshake(), /X25519 is not supported/);
        await assert.rejects(pureApi.runHandshake(), /X25519 is not supported/);
    } finally {
        if (previousCrypto) {
            Object.defineProperty(globalThis, 'crypto', previousCrypto);
        } else {
            delete globalThis.crypto;
        }
    }
});

test('paper omits synthetic constant-time figure and does not claim observed TVLA results', () => {
    const paper = fs.readFileSync(path.join(ROOT, 'paper/main.tex'), 'utf8');

    assert.doesNotMatch(paper, /fig1_ct_ttest/);
    assert.doesNotMatch(paper, /Across \$K=10.*observed/i);
    assert.doesNotMatch(paper, /\bSupabase\b/i);
    assert.match(paper, /\\text\{HMAC-SHA-256\}\(0\^\{32\}, \\text\{IKM\}\)/);
});

test('paper has one canonical source folder with current generated figures', () => {
    const paperDir = path.join(ROOT, 'paper');
    assert.ok(!fs.existsSync(path.join(ROOT, 'submission')), 'Duplicate submission directory must be removed');
    assert.ok(!fs.existsSync(path.join(paperDir, 'fig1_ct_ttest.pdf')), 'Synthetic fig1_ct_ttest.pdf must be removed from paper/');
    for (const relPath of [
        'README.md',
        'main.tex',
        'main.pdf',
        'references.bib',
        'fig2_boxplot_wasm_vs_js.pdf',
        'fig3_timing_breakdown.pdf',
        'fig5_wasm_capabilities.pdf',
        'fig6_browser_engine.pdf',
        'fig8_latency_vs_mips.pdf',
    ]) {
        assert.ok(fs.existsSync(path.join(paperDir, relPath)), `Missing canonical paper file: ${relPath}`);
    }

    const generatedFigure = fs.readFileSync(path.join(ROOT, 'analysis/figures/fig2_boxplot_wasm_vs_js.pdf'));
    const paperFigure = fs.readFileSync(path.join(paperDir, 'fig2_boxplot_wasm_vs_js.pdf'));
    assert.ok(generatedFigure.equals(paperFigure), 'Paper figure must match the generated boxplot figure');
});

test('tCritical() linearly interpolates intermediate degrees of freedom', async () => {
    const utils = await loadEsmInVm('src/js/benchmark-utils.js');
    assert.equal(utils.tCritical(1), 12.706);
    assert.equal(utils.tCritical(30), 2.042);
    assert.equal(utils.tCritical(40), 2.021);
    const t35 = utils.tCritical(35);
    assert.ok(t35 > 2.021 && t35 < 2.042, `tCritical(35) should interpolate between 2.021 and 2.042, got ${t35}`);
    assert.ok(Math.abs(t35 - 2.0315) < 1e-9, `expected 2.0315, got ${t35}`);
    assert.equal(utils.tCritical(500), 1.960);
});

test('summarizeTimingResults() computes sample standard deviation (N-1)', async () => {
    const utils = await loadEsmInVm('src/js/benchmark-utils.js');
    // Values [2, 4, 4, 4, 5, 5, 7, 9]: mean = 5, sum((x-m)^2) = 32
    // Sample SD = sqrt(32 / 7) ≈ 2.138 (Population SD would be 2.000)
    const vals = [2, 4, 4, 4, 5, 5, 7, 9];
    const summary = utils.summarizeTimingResults(vals.map(v => ({ timing: { totalHandshakeMs: v } })));
    assert.equal(summary.totalHandshakeMs.mean, 5);
    assert.equal(summary.totalHandshakeMs.stdDev, 2.138);
});

test('validateMlkemEncapsulationKey() enforces FIPS 203 §7.2 length and modulus checks', async () => {
    const utils = await loadEsmInVm('src/js/benchmark-utils.js');
    const validPk = new Uint8Array(1184); // all 0s -> all coefficients 0 < 3329
    assert.doesNotThrow(() => utils.validateMlkemEncapsulationKey(validPk));

    // Wrong length
    assert.throws(() => utils.validateMlkemEncapsulationKey(new Uint8Array(1183)), /length/i);

    // Coefficient c0 = 3329 (0x0D01) in bytes 0..1 -> must reject
    const badPkExactQ = new Uint8Array(1184);
    badPkExactQ[0] = 3329 & 0xff;
    badPkExactQ[1] = (3329 >> 8) & 0x0f;
    assert.throws(() => utils.validateMlkemEncapsulationKey(badPkExactQ), /FIPS 203/);

    // Coefficient c1 = 4095 (0x0FFF) in bytes 1..2 -> must reject
    const badPkMax = new Uint8Array(1184);
    badPkMax[1] = 0xf0;
    badPkMax[2] = 0xff;
    assert.throws(() => utils.validateMlkemEncapsulationKey(badPkMax), /FIPS 203/);
});

test('WASM ML-KEM-768 binary interoperates bit-for-bit with @noble/post-quantum (FIPS 203)', async () => {
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    const MLKEMModule = req(path.join(ROOT, 'dist/mlkem768.js'));
    const mod = await MLKEMModule();
    const { ml_kem768 } = await import('@noble/post-quantum/ml-kem.js');

    const PK_LEN = 1184, SK_LEN = 2400, CT_LEN = 1088, SS_LEN = 32;
    const alloc = n => mod.ccall('mlkem_malloc', 'number', ['number'], [n]);
    const free = p => mod.ccall('mlkem_free', null, ['number'], [p]);
    const read = (p, n) => new Uint8Array(mod.HEAPU8.buffer, p, n).slice();

    // Direction 1: WASM KeyGen -> @noble Encaps -> WASM Decaps
    const pkPtr = alloc(PK_LEN), skPtr = alloc(SK_LEN), ctPtr = alloc(CT_LEN), ssPtr = alloc(SS_LEN);
    try {
        assert.equal(mod.ccall('mlkem_keypair', 'number', ['number', 'number'], [pkPtr, skPtr]), 0);
        const wasmPk = read(pkPtr, PK_LEN);
        const wasmSk = read(skPtr, SK_LEN);

        const nobleEnc = ml_kem768.encapsulate(wasmPk);
        mod.writeArrayToMemory(nobleEnc.cipherText, ctPtr);
        assert.equal(mod.ccall('mlkem_dec', 'number', ['number', 'number', 'number'], [ssPtr, ctPtr, skPtr]), 0);
        const wasmDecSs = read(ssPtr, SS_LEN);
        assert.deepEqual(wasmDecSs, nobleEnc.sharedSecret, 'WASM decaps must match @noble encaps shared secret');

        // FO implicit rejection: corrupt ciphertext and verify bit-for-bit identical rejection key J(z || ct')
        const badCt = nobleEnc.cipherText.slice();
        badCt[0] ^= 0x01;
        mod.writeArrayToMemory(badCt, ctPtr);
        assert.equal(mod.ccall('mlkem_dec', 'number', ['number', 'number', 'number'], [ssPtr, ctPtr, skPtr]), 0);
        const wasmRejSs = read(ssPtr, SS_LEN);
        const nobleRejSs = ml_kem768.decapsulate(badCt, wasmSk);
        assert.deepEqual(wasmRejSs, nobleRejSs, 'WASM FO implicit rejection key must match @noble bit-for-bit');
        assert.notDeepEqual(wasmRejSs, nobleEnc.sharedSecret, 'Rejection key must differ from valid shared secret');

        // Direction 2: @noble KeyGen -> WASM Encaps -> @noble Decaps
        const nobleKeys = ml_kem768.keygen();
        mod.writeArrayToMemory(nobleKeys.publicKey, pkPtr);
        assert.equal(mod.ccall('mlkem_enc', 'number', ['number', 'number', 'number'], [ctPtr, ssPtr, pkPtr]), 0);
        const wasmCt = read(ctPtr, CT_LEN);
        const wasmEncSs = read(ssPtr, SS_LEN);
        const nobleDecSs = ml_kem768.decapsulate(wasmCt, nobleKeys.secretKey);
        assert.deepEqual(nobleDecSs, wasmEncSs, '@noble decaps must match WASM encaps shared secret');
    } finally {
        free(pkPtr); free(skPtr); free(ctPtr); free(ssPtr);
    }
});

test('runHandshake reports single-peer client/server latency split and keyExchangeOnlyMs', async () => {
    const pureApi = await loadEsmInVm('src/js/purejs-wrapper.js');
    const res = await pureApi.runHandshake();
    assert.equal(res.keysMatch, true);
    assert.equal(res.aeadMatch, true);

    const { clientHandshakeMs, serverHandshakeMs, keyExchangeOnlyMs, totalHandshakeMs } = res.timing;
    for (const [label, val] of Object.entries({ clientHandshakeMs, serverHandshakeMs, keyExchangeOnlyMs, totalHandshakeMs })) {
        assert.equal(typeof val, 'number', `${label} must be a number`);
        assert.ok(Number.isFinite(val) && val >= 0, `${label} must be finite and >= 0, got ${val}`);
    }
    assert.ok(
        Math.abs(keyExchangeOnlyMs - (clientHandshakeMs + serverHandshakeMs)) <= 0.002,
        `keyExchangeOnlyMs (${keyExchangeOnlyMs}) should equal client (${clientHandshakeMs}) + server (${serverHandshakeMs})`,
    );
    assert.ok(
        keyExchangeOnlyMs <= totalHandshakeMs + 0.05,
        `keyExchangeOnlyMs (${keyExchangeOnlyMs}) should not exceed totalHandshakeMs (${totalHandshakeMs})`,
    );
});

test('WASM wrapper throws on mlkem_malloc NULL (OOM) and frees prior allocations', async () => {
    const wasmApi = await loadEsmInVm('src/js/mlkem768-wrapper.js');
    const freed = [];
    let allocCalls = 0;
    const prevWindow = globalThis.window;
    globalThis.window = {
        MLKEMModule: () => ({
            HEAPU8: new Uint8Array(64),
            ccall(fn, _ret, _types, args) {
                if (fn === 'mlkem_malloc') {
                    allocCalls++;
                    return allocCalls === 1 ? 1024 : 0; // second malloc fails with NULL
                }
                if (fn === 'mlkem_free') {
                    freed.push(args[0]);
                }
                return 0;
            },
            writeArrayToMemory() {
                throw new Error('Must not write to WASM memory after OOM');
            },
        }),
    };
    try {
        wasmApi.resetModule();
        // Restore mock factory after resetModule() clears window.MLKEMModule
        globalThis.window.MLKEMModule = () => ({
            HEAPU8: new Uint8Array(64),
            ccall(fn, _ret, _types, args) {
                if (fn === 'mlkem_malloc') {
                    allocCalls++;
                    return allocCalls === 1 ? 1024 : 0;
                }
                if (fn === 'mlkem_free') {
                    freed.push(args[0]);
                }
                return 0;
            },
            writeArrayToMemory() {
                throw new Error('Must not write to WASM memory after OOM');
            },
        });
        await wasmApi.loadModule();
        await assert.rejects(wasmApi.mlkemKeyGen(), /WASM out of memory: mlkem_malloc\(2400\) returned NULL/);
        assert.deepEqual(freed, [1024], 'First allocation must be freed when second allocation fails');
    } finally {
        wasmApi.resetModule();
        if (prevWindow === undefined) delete globalThis.window;
        else globalThis.window = prevWindow;
    }
});

test('repo-release hygiene: no secrets, rogue files, or empty required artifacts', (t) => {
    const releaseDir = path.join(ROOT, 'repo-release');
    if (!fs.existsSync(releaseDir) || fs.readdirSync(releaseDir).length === 0) {
        t.skip('repo-release directory not populated');
        return;
    }

    const requiredFiles = [
        'index.html',
        'dist/mlkem768.js',
        'dist/mlkem768.wasm',
        'src/js/benchmark-utils.js',
        'src/js/mlkem768-wrapper.js',
        'src/js/purejs-wrapper.js',
        'src/js/telemetry.js',
        'run/index.html',
        'run/pure-js.html',
    ];
    for (const rel of requiredFiles) {
        const full = path.join(releaseDir, rel);
        assert.ok(fs.existsSync(full), `Missing required release file: ${rel}`);
        assert.ok(fs.statSync(full).size > 0, `Release file is empty: ${rel}`);
    }

    assert.ok(!fs.existsSync(path.join(releaseDir, 'dashboard')), 'Dashboard must not be included in repo-release');
    const forbiddenNames = new Set(['__pycache__', '.DS_Store', 'node_modules', '.env', '.env.local']);
    const supabaseUrlRe = /https:\/\/(?!YOUR_PROJECT_REF\b)[a-z0-9]+\.supabase\.co/i;
    const jwtRe = /eyJ[a-zA-Z0-9_-]{10,}\.eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}/;
    const apiCredentialRe = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?(?:key|token)|client[_-]?secret|service[_-]?role[_-]?key|anon[_-]?key|jwt)(?=["']?\s*[:=])["']?\s*[:=]\s*["'](?!REDACTED\b|YOUR_|REPLACE_ME|CHANGEME)[^"']+/i;
    const knownApiKeyRe = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|sk_(?:live|test)_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|glpat-[A-Za-z0-9_-]{20,})\b/;

    function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === '.git') continue;
            assert.ok(!forbiddenNames.has(entry.name), `Forbidden entry in repo-release: ${path.join(dir, entry.name)}`);
            assert.ok(!entry.name.startsWith('temp_'), `Forbidden temp file in repo-release: ${entry.name}`);

            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (/\.(js|mjs|html|py|md|json|tex|bib|txt|yml|yaml)$/i.test(entry.name)) {
                const content = fs.readFileSync(full, 'utf8');
                assert.ok(!supabaseUrlRe.test(content), `Unredacted Supabase URL in ${full}`);
                assert.ok(!jwtRe.test(content), `Unredacted JWT/anon key in ${full}`);
                assert.ok(!apiCredentialRe.test(content), `Unredacted API credential in ${full}`);
                assert.ok(!knownApiKeyRe.test(content), `Unredacted provider API key in ${full}`);
            }
        }
    }
    walk(releaseDir);
});
