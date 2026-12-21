import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_PATH = path.join(ROOT, 'tests/fixtures/nist-acvp-mlkem768-fips203.json');
const VECTORS = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));

function hexToBytes(hex) {
    return new Uint8Array(Buffer.from(hex, 'hex'));
}

function bytesToHex(bytes) {
    return Buffer.from(bytes).toString('hex').toUpperCase();
}

async function loadBenchmarkUtils() {
    const absPath = path.join(ROOT, 'src/js/benchmark-utils.js');
    const code = fs.readFileSync(absPath, 'utf8');
    const mod = new vm.SourceTextModule(code, { identifier: absPath });
    await mod.link(() => { throw new Error('Unexpected import in benchmark-utils.js'); });
    await mod.evaluate();
    return mod.namespace;
}

test('NIST ACVP FIPS 203 ML-KEM-768 keyGen KAT vectors (@noble/post-quantum)', async () => {
    const { ml_kem768 } = await import('@noble/post-quantum/ml-kem.js');
    assert.ok(VECTORS.keyGen.length >= 3, 'Expected at least 3 ACVP keyGen vectors');

    for (const tc of VECTORS.keyGen) {
        const seed = new Uint8Array(64);
        seed.set(hexToBytes(tc.d), 0);
        seed.set(hexToBytes(tc.z), 32);

        const { publicKey, secretKey } = ml_kem768.keygen(seed);
        assert.equal(bytesToHex(publicKey), tc.ek, `ACVP keyGen tcId=${tc.tcId}: ek mismatch`);
        assert.equal(bytesToHex(secretKey), tc.dk, `ACVP keyGen tcId=${tc.tcId}: dk mismatch`);
    }
});

test('NIST ACVP FIPS 203 ML-KEM-768 encapsulation & decapsulation KAT vectors (@noble/post-quantum)', async () => {
    const { ml_kem768 } = await import('@noble/post-quantum/ml-kem.js');
    assert.ok(VECTORS.encapsulation.length >= 3, 'Expected at least 3 ACVP encapsulation vectors');
    assert.ok(VECTORS.decapsulation.length >= 3, 'Expected at least 3 ACVP decapsulation vectors');

    for (const tc of VECTORS.encapsulation) {
        const { cipherText, sharedSecret } = ml_kem768.encapsulate(hexToBytes(tc.ek), hexToBytes(tc.m));
        assert.equal(bytesToHex(cipherText), tc.c, `ACVP encap tcId=${tc.tcId}: c mismatch`);
        assert.equal(bytesToHex(sharedSecret), tc.k, `ACVP encap tcId=${tc.tcId}: k mismatch`);
    }

    for (const tc of VECTORS.decapsulation) {
        const sharedSecret = ml_kem768.decapsulate(hexToBytes(tc.c), hexToBytes(tc.dk));
        assert.equal(bytesToHex(sharedSecret), tc.k, `ACVP decap tcId=${tc.tcId}: k mismatch`);
    }
});

test('NIST ACVP FIPS 203 ML-KEM-768 KAT vectors (vendored browser bundle)', async () => {
    const absPath = path.join(ROOT, 'src/assets/js/noble-ml-kem-0.6.1.js');
    const code = fs.readFileSync(absPath, 'utf8');
    const mod = new vm.SourceTextModule(code, { identifier: absPath });
    await mod.link(() => { throw new Error('Vendored bundle must be self-contained with zero imports'); });
    await mod.evaluate();
    const { ml_kem768 } = mod.namespace;

    for (const tc of VECTORS.keyGen) {
        const seed = new Uint8Array(64);
        seed.set(hexToBytes(tc.d), 0);
        seed.set(hexToBytes(tc.z), 32);
        const { publicKey, secretKey } = ml_kem768.keygen(seed);
        assert.equal(bytesToHex(publicKey), tc.ek, `Vendored ACVP keyGen tcId=${tc.tcId}: ek mismatch`);
        assert.equal(bytesToHex(secretKey), tc.dk, `Vendored ACVP keyGen tcId=${tc.tcId}: dk mismatch`);
    }
    for (const tc of VECTORS.encapsulation) {
        const { cipherText, sharedSecret } = ml_kem768.encapsulate(hexToBytes(tc.ek), hexToBytes(tc.m));
        assert.equal(bytesToHex(cipherText), tc.c, `Vendored ACVP encap tcId=${tc.tcId}: c mismatch`);
        assert.equal(bytesToHex(sharedSecret), tc.k, `Vendored ACVP encap tcId=${tc.tcId}: k mismatch`);
    }
    for (const tc of VECTORS.decapsulation) {
        const sharedSecret = ml_kem768.decapsulate(hexToBytes(tc.c), hexToBytes(tc.dk));
        assert.equal(bytesToHex(sharedSecret), tc.k, `Vendored ACVP decap tcId=${tc.tcId}: k mismatch`);
    }
});

test('NIST ACVP FIPS 203 ML-KEM-768 decapsulation KAT vectors (compiled WASM binary)', async () => {
    const req = createRequire(import.meta.url);
    const MLKEMModule = req(path.join(ROOT, 'dist/mlkem768.js'));
    const mod = await MLKEMModule();

    const SK_LEN = 2400;
    const CT_LEN = 1088;
    const SS_LEN = 32;

    const ssPtr = mod.ccall('mlkem_malloc', 'number', ['number'], [SS_LEN]);
    const ctPtr = mod.ccall('mlkem_malloc', 'number', ['number'], [CT_LEN]);
    const skPtr = mod.ccall('mlkem_malloc', 'number', ['number'], [SK_LEN]);

    try {
        for (const tc of VECTORS.decapsulation) {
            mod.writeArrayToMemory(hexToBytes(tc.c), ctPtr);
            mod.writeArrayToMemory(hexToBytes(tc.dk), skPtr);

            const ret = mod.ccall('mlkem_dec', 'number', ['number', 'number', 'number'], [ssPtr, ctPtr, skPtr]);
            assert.equal(ret, 0, `WASM mlkem_dec failed on ACVP decap tcId=${tc.tcId}`);

            const actual = new Uint8Array(mod.HEAPU8.buffer, ssPtr, SS_LEN).slice();
            assert.equal(bytesToHex(actual), tc.k, `WASM ACVP decap tcId=${tc.tcId}: k mismatch`);
        }
    } finally {
        mod.ccall('mlkem_zeroize', null, ['number', 'number'], [ssPtr, SS_LEN]);
        mod.ccall('mlkem_zeroize', null, ['number', 'number'], [skPtr, SK_LEN]);
        mod.ccall('mlkem_free', null, ['number'], [ssPtr]);
        mod.ccall('mlkem_free', null, ['number'], [ctPtr]);
        mod.ccall('mlkem_free', null, ['number'], [skPtr]);
    }
});

test('NIST ACVP FIPS 203 ML-KEM-768 encapsulationKeyCheck vectors (validateMlkemEncapsulationKey)', async () => {
    const utils = await loadBenchmarkUtils();
    assert.ok(VECTORS.encapsulationKeyCheck.length >= 4, 'Expected valid + invalid ACVP encapsulationKeyCheck vectors');

    for (const tc of VECTORS.encapsulationKeyCheck) {
        const ek = hexToBytes(tc.ek);
        if (tc.testPassed) {
            assert.doesNotThrow(
                () => utils.validateMlkemEncapsulationKey(ek),
                `ACVP encapsulationKeyCheck tcId=${tc.tcId} should PASS`,
            );
        } else {
            assert.throws(
                () => utils.validateMlkemEncapsulationKey(ek),
                /Invalid ML-KEM-768 encapsulation key/,
                `ACVP encapsulationKeyCheck tcId=${tc.tcId} should FAIL`,
            );
        }
    }
});

test('NIST ACVP FIPS 203 ML-KEM-768 deterministic C sources KAT (keyGen, encap, decap, ekCheck)', (t) => {
    let compiler = null;
    for (const candidate of ['gcc', 'clang', 'cc']) {
        try {
            execFileSync(candidate, ['--version'], { stdio: 'ignore' });
            compiler = candidate;
            break;
        } catch (_) {}
    }
    if (!compiler) {
        t.skip('No native C compiler (gcc/clang/cc) available in PATH');
        return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starrycrypt-acvp-'));
    try {
        const harnessPath = path.join(tmpDir, 'acvp_runner.c');
        const binPath = path.join(tmpDir, 'acvp_runner');

        const harnessCode = `
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include "kem.h"
#include "fips202.h"

static int hex_to_bytes(const char *hex, uint8_t *out, size_t max_len) {
    size_t n = strlen(hex);
    if (n % 2 != 0 || n / 2 > max_len) return -1;
    for (size_t i = 0; i < n / 2; i++) {
        unsigned int v = 0;
        if (sscanf(hex + 2 * i, "%2x", &v) != 1) return -1;
        out[i] = (uint8_t)v;
    }
    return (int)(n / 2);
}

static void print_hex(const uint8_t *buf, size_t len) {
    for (size_t i = 0; i < len; i++) printf("%02X", buf[i]);
}

static int mlkem_check_pk(const uint8_t *pk) {
    const size_t polyvec_bytes = 3 * 384;
    for (size_t i = 0; i < polyvec_bytes; i += 3) {
        uint16_t c0 = (uint16_t)pk[i] | (((uint16_t)pk[i + 1] & 0x0Fu) << 8);
        uint16_t c1 = ((uint16_t)pk[i + 1] >> 4) | ((uint16_t)pk[i + 2] << 4);
        if (c0 >= 3329u || c1 >= 3329u) return -1;
    }
    return 0;
}

static int mlkem_check_sk(const uint8_t *sk) {
    uint8_t computed[32];
    uint8_t diff = 0;
    sha3_256(computed, sk + 1152, 1184);
    for (size_t i = 0; i < 32; i++) {
        diff |= (uint8_t)(computed[i] ^ sk[2336 + i]);
    }
    return diff == 0 ? 0 : -1;
}

int main(int argc, char **argv) {
    if (argc < 3) return 2;
    if (strcmp(argv[1], "keygen") == 0) {
        uint8_t coins[64], pk[1184], sk[2400];
        if (hex_to_bytes(argv[2], coins, sizeof(coins)) != 64) return 3;
        PQCLEAN_MLKEM768_CLEAN_crypto_kem_keypair_derand(pk, sk, coins);
        print_hex(pk, sizeof(pk));
        printf("\\n");
        print_hex(sk, sizeof(sk));
        printf("\\n");
        return 0;
    }
    if (strcmp(argv[1], "encap") == 0 && argc >= 4) {
        uint8_t pk[1184], m[32], ct[1088], ss[32];
        if (hex_to_bytes(argv[2], pk, sizeof(pk)) != 1184) return 3;
        if (hex_to_bytes(argv[3], m, sizeof(m)) != 32) return 4;
        if (mlkem_check_pk(pk) != 0) return 5;
        PQCLEAN_MLKEM768_CLEAN_crypto_kem_enc_derand(ct, ss, pk, m);
        print_hex(ct, sizeof(ct));
        printf("\\n");
        print_hex(ss, sizeof(ss));
        printf("\\n");
        return 0;
    }
    if (strcmp(argv[1], "decap") == 0 && argc >= 4) {
        uint8_t dk[2400], ct[1088], ss[32];
        if (hex_to_bytes(argv[2], dk, sizeof(dk)) != 2400) return 3;
        if (hex_to_bytes(argv[3], ct, sizeof(ct)) != 1088) return 4;
        PQCLEAN_MLKEM768_CLEAN_crypto_kem_dec(ss, ct, dk);
        print_hex(ss, sizeof(ss));
        printf("\\n");
        return 0;
    }
    if (strcmp(argv[1], "ekcheck") == 0) {
        uint8_t pk[1184];
        int len = hex_to_bytes(argv[2], pk, sizeof(pk));
        printf("%s\\n", (len == 1184 && mlkem_check_pk(pk) == 0) ? "PASS" : "FAIL");
        return 0;
    }
    if (strcmp(argv[1], "skcheck") == 0) {
        uint8_t sk[2400];
        int len = hex_to_bytes(argv[2], sk, sizeof(sk));
        printf("%s\\n", (len == 2400 && mlkem_check_sk(sk) == 0) ? "PASS" : "FAIL");
        return 0;
    }
    return 1;
}
`;
        fs.writeFileSync(harnessPath, harnessCode, 'utf8');

        const cSources = [
            'cbd.c', 'fips202.c', 'indcpa.c', 'kem.c', 'ntt.c',
            'poly.c', 'polyvec.c', 'randombytes.c', 'reduce.c',
            'symmetric-shake.c', 'verify.c',
        ].map(f => path.join(ROOT, 'src/wasm', f));

        execFileSync(compiler, [
            '-O2',
            `-I${path.join(ROOT, 'src/wasm')}`,
            harnessPath,
            ...cSources,
            '-o',
            binPath,
        ], { stdio: 'pipe' });

        // 1. KeyGen KATs
        for (const tc of VECTORS.keyGen) {
            const out = execFileSync(binPath, ['keygen', tc.d + tc.z], { encoding: 'utf8' }).trim().split('\n');
            assert.equal(out[0], tc.ek, `C ACVP keyGen tcId=${tc.tcId}: ek mismatch`);
            assert.equal(out[1], tc.dk, `C ACVP keyGen tcId=${tc.tcId}: dk mismatch`);
        }

        // 2. Encapsulation KATs
        for (const tc of VECTORS.encapsulation) {
            const out = execFileSync(binPath, ['encap', tc.ek, tc.m], { encoding: 'utf8' }).trim().split('\n');
            assert.equal(out[0], tc.c, `C ACVP encap tcId=${tc.tcId}: c mismatch`);
            assert.equal(out[1], tc.k, `C ACVP encap tcId=${tc.tcId}: k mismatch`);
        }

        // 3. Decapsulation KATs
        for (const tc of VECTORS.decapsulation) {
            const out = execFileSync(binPath, ['decap', tc.dk, tc.c], { encoding: 'utf8' }).trim();
            assert.equal(out, tc.k, `C ACVP decap tcId=${tc.tcId}: k mismatch`);
        }

        // 4. Encapsulation Key Check KATs
        for (const tc of VECTORS.encapsulationKeyCheck) {
            const out = execFileSync(binPath, ['ekcheck', tc.ek], { encoding: 'utf8' }).trim();
            assert.equal(out, tc.testPassed ? 'PASS' : 'FAIL', `C ACVP ekcheck tcId=${tc.tcId} mismatch`);
        }

        // 5. Decapsulation Key H(ek) Check (FIPS 203 §7.3): valid dk passes, corrupted H(ek) fails
        const sampleDk = VECTORS.keyGen[0].dk;
        assert.equal(execFileSync(binPath, ['skcheck', sampleDk], { encoding: 'utf8' }).trim(), 'PASS');
        const corruptedDkBytes = hexToBytes(sampleDk);
        corruptedDkBytes[2336] ^= 0xff;
        assert.equal(execFileSync(binPath, ['skcheck', bytesToHex(corruptedDkBytes)], { encoding: 'utf8' }).trim(), 'FAIL');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
