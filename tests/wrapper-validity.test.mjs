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
    const pureApi = await loadEsmInVm('src/js/purejs-wrapper.js', {
        'https://esm.sh/@noble/post-quantum@0.6.1/ml-kem': 'export const ml_kem768 = {};',
    });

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

test('repo-release hygiene: no secrets, rogue files, or empty required artifacts', (t) => {
    const releaseDir = path.join(ROOT, 'repo-release');
    if (!fs.existsSync(releaseDir)) {
        t.skip('repo-release directory not present');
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
                assert.doesNotMatch(
                    content,
                    /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|bearer|jwt|client[_-]?secret|service[_-]?role[_-]?key|anon[_-]?key)(?=["']?\s*[:=])["']?\s*[:=]\s*["']?(?!REDACTED\b|YOUR_|REPLACE_ME|CHANGEME)[^\s"'`,;}\]]+/i,
                    `Unredacted API credential in ${full}`,
                );
            }
        }
    }
    walk(releaseDir);
});
