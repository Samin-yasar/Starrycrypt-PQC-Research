#include <emscripten.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "api.h"
#include "fips202.h"

/* 
 * Compile-time assertions to strictly enforce FIPS 203 byte lengths.
 * If the underlying PQClean implementation or params.h ever drift
 * from the finalized standard, the WASM build will explicitly fail.
 */
_Static_assert(PQCLEAN_MLKEM768_CLEAN_CRYPTO_PUBLICKEYBYTES == 1184, "FIPS 203 ML-KEM-768 public key size must be 1184 bytes");
_Static_assert(PQCLEAN_MLKEM768_CLEAN_CRYPTO_CIPHERTEXTBYTES == 1088, "FIPS 203 ML-KEM-768 ciphertext size must be 1088 bytes");
_Static_assert(PQCLEAN_MLKEM768_CLEAN_CRYPTO_SECRETKEYBYTES == 2400, "FIPS 203 ML-KEM-768 secret key size must be 2400 bytes");
_Static_assert(PQCLEAN_MLKEM768_CLEAN_CRYPTO_BYTES == 32, "FIPS 203 ML-KEM-768 shared secret size must be 32 bytes");

/* Memory Management */

EMSCRIPTEN_KEEPALIVE
void* mlkem_malloc(size_t n) { 
    return malloc(n); 
}

/*
 * mlkem_free — plain allocator free. Does NOT zeroize.
 * CONTRACT: callers MUST call mlkem_zeroize(ptr, size) before mlkem_free
 * for any buffer that holds secret key material or shared secrets.
 * Failure to do so may leave sensitive data in the WASM heap.
 */
EMSCRIPTEN_KEEPALIVE
void mlkem_free(void* ptr) {
    if (ptr) free(ptr);
}

EMSCRIPTEN_KEEPALIVE
void mlkem_zeroize(void* ptr, size_t n) {
    if (ptr && n) {
        volatile unsigned char* p = (volatile unsigned char*)ptr;
        while (n--) *p++ = 0;
    }
}

/* FIPS 203 ML-KEM-768 Core Operations */

EMSCRIPTEN_KEEPALIVE
int mlkem_keypair(uint8_t* pk, uint8_t* sk) {
    /* pk requires 1184 bytes, sk requires 2400 bytes */
    return PQCLEAN_MLKEM768_CLEAN_crypto_kem_keypair(pk, sk);
}

/*
 * FIPS 203 §7.2 encapsulation key modulus check:
 * Every 12-bit coefficient in the packed polynomial vector (first 1152 bytes
 * of pk) must be strictly less than q = 3329.
 */
static int mlkem_check_pk(const uint8_t* pk) {
    const size_t polyvec_bytes = 3 * 384; /* KYBER_K * KYBER_POLYBYTES = 1152 */
    for (size_t i = 0; i < polyvec_bytes; i += 3) {
        uint16_t c0 = (uint16_t)pk[i] | (((uint16_t)pk[i + 1] & 0x0Fu) << 8);
        uint16_t c1 = ((uint16_t)pk[i + 1] >> 4) | ((uint16_t)pk[i + 2] << 4);
        if (c0 >= 3329u || c1 >= 3329u) {
            return -1;
        }
    }
    return 0;
}

EMSCRIPTEN_KEEPALIVE
int mlkem_enc(uint8_t* ct, uint8_t* ss, const uint8_t* pk) {
    /* ct requires 1088 bytes, ss requires 32 bytes, pk requires 1184 bytes */
    if (mlkem_check_pk(pk) != 0) {
        return -1;
    }
    return PQCLEAN_MLKEM768_CLEAN_crypto_kem_enc(ct, ss, pk);
}

/*
 * FIPS 203 §7.3 decapsulation key hash check:
 * Verify that the embedded 32-byte hash H(ek) at sk[2336..2367] equals
 * SHA3-256(sk[1152..2335]) in constant time.
 */
static int mlkem_check_sk(const uint8_t* sk) {
    const size_t ek_offset = 1152; /* KYBER_INDCPA_SECRETKEYBYTES */
    const size_t ek_len    = 1184; /* KYBER_PUBLICKEYBYTES */
    const size_t h_offset  = 2336; /* ek_offset + ek_len */
    uint8_t computed[32];
    uint8_t diff = 0;

    sha3_256(computed, sk + ek_offset, ek_len);
    for (size_t i = 0; i < 32; i++) {
        diff |= (uint8_t)(computed[i] ^ sk[h_offset + i]);
    }
    mlkem_zeroize(computed, sizeof(computed));
    return diff == 0 ? 0 : -1;
}

EMSCRIPTEN_KEEPALIVE
int mlkem_dec(uint8_t* ss, const uint8_t* ct, const uint8_t* sk) {
    /* ss requires 32 bytes, ct requires 1088 bytes, sk requires 2400 bytes */
    if (mlkem_check_sk(sk) != 0) {
        return -1;
    }
    return PQCLEAN_MLKEM768_CLEAN_crypto_kem_dec(ss, ct, sk);
}

/* Supplemental FIPS 202 Hash Functions */

EMSCRIPTEN_KEEPALIVE
void sha3_256_wasm(uint8_t* out, const uint8_t* in, size_t inlen) {
    sha3_256(out, in, inlen);
}

EMSCRIPTEN_KEEPALIVE
void sha3_512_wasm(uint8_t* out, const uint8_t* in, size_t inlen) {
    sha3_512(out, in, inlen);
}

EMSCRIPTEN_KEEPALIVE
void shake256_wasm(uint8_t* out, size_t outlen, const uint8_t* in, size_t inlen) {
    shake256(out, outlen, in, inlen);
}
