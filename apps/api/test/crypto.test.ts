import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generateHumanCode,
  hashOpaqueToken,
  hashPassword,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from '../src/services/crypto.js';
import { FAST_TEST_ARGON2 } from './helpers/test-app.js';

describe('Crypto & Token Services', () => {
  const hexKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const jwtSecret = 'unit-test-jwt-secret-with-more-than-32-chars';

  it('hashes and verifies passwords with Argon2id', async () => {
    const hash = await hashPassword('my-strong-passphrase', FAST_TEST_ARGON2);
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'my-strong-passphrase')).toBe(true);
    expect(await verifyPassword(hash, 'wrong-passphrase')).toBe(false);
  });

  it('signs and verifies short-lived HS256 JWTs and rejects tampering', async () => {
    const token = await signAccessToken(
      {
        userId: '11111111-2222-3333-4444-555555555555',
        username: 'alice',
        role: 'member',
        tokenVersion: 0,
      },
      jwtSecret,
      900,
    );

    const verified = await verifyAccessToken(token, jwtSecret);
    expect(verified).toEqual({
      userId: '11111111-2222-3333-4444-555555555555',
      username: 'alice',
      role: 'member',
      tokenVersion: 0,
    });

    expect(await verifyAccessToken(token, 'different-secret-that-is-also-32-chars')).toBeNull();
    expect(await verifyAccessToken(`${token}tampered`, jwtSecret)).toBeNull();
  });

  it('encrypts and decrypts secrets via AES-256-GCM and rejects tampered ciphertext', () => {
    const plaintext = 'strava-refresh-token-xyz-987654321';
    const enc1 = encryptSecret(plaintext, hexKey);
    const enc2 = encryptSecret(plaintext, hexKey);

    expect(enc1).not.toBe(enc2); // fresh random IV every call
    expect(enc1.startsWith('v1:')).toBe(true);
    expect(decryptSecret(enc1, hexKey)).toBe(plaintext);

    const parts = enc1.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:deadbeef`;
    expect(() => decryptSecret(tampered, hexKey)).toThrow();
  });

  it('hashes opaque tokens deterministically and produces clean human codes', () => {
    expect(hashOpaqueToken('abc')).toBe(hashOpaqueToken('abc'));
    expect(hashOpaqueToken('abc')).not.toBe(hashOpaqueToken('abcd'));

    const code = generateHumanCode(8, 'STRIDE');
    expect(code).toMatch(/^STRIDE-[2-9A-HJ-NP-Z]{8}$/);
  });
});
