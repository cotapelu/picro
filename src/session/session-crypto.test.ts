// SPDX-License-Identifier: Apache-2.0
// Tests cho AES-256-GCM session crypto helpers (F-22 — AUDIT.md).
// Bất biến: round-trip; sai password ⇒ throw (auth tag, không im lặng);
// cùng plaintext 2 lần ⇒ blob khác nhau (salt/iv ngẫu nhiên).
import { describe, it, expect } from 'vitest';
import {
  encryptSessionTextSecure,
  decryptSessionTextSecure,
  encryptSessionText,
  decryptSessionText,
} from './session-manager-helpers.js';

describe('encryptSessionTextSecure / decryptSessionTextSecure (AES-256-GCM)', () => {
  it('round-trips text and unicode', () => {
    const text = 'secret payload — tiếng Việt có dấu 🔐';
    const encrypted = encryptSessionTextSecure(text, 'pw');
    expect(decryptSessionTextSecure(encrypted, 'pw')).toBe(text);
  });

  it('round-trips empty string', () => {
    const encrypted = encryptSessionTextSecure('', 'pw');
    expect(decryptSessionTextSecure(encrypted, 'pw')).toBe('');
  });

  it('throws on wrong password (GCM auth tag — không trả garbage)', () => {
    const encrypted = encryptSessionTextSecure('payload', 'right');
    expect(() => decryptSessionTextSecure(encrypted, 'wrong')).toThrow();
  });

  it('throws on tampered ciphertext', () => {
    const encrypted = encryptSessionTextSecure('payload', 'pw');
    const blob = Buffer.from(encrypted, 'base64');
    blob[blob.length - 1] ^= 0xff; // flip bit cuối ciphertext
    expect(() => decryptSessionTextSecure(blob.toString('base64'), 'pw')).toThrow();
  });

  it('throws on truncated payload', () => {
    expect(() => decryptSessionTextSecure('c2hvcnQ=', 'pw')).toThrow('too short');
  });

  it('produces different blobs for the same input (random salt + iv)', () => {
    const one = encryptSessionTextSecure('same text', 'pw');
    const two = encryptSessionTextSecure('same text', 'pw');
    expect(one).not.toBe(two);
    expect(decryptSessionTextSecure(one, 'pw')).toBe('same text');
    expect(decryptSessionTextSecure(two, 'pw')).toBe('same text');
  });

  it('is NOT the legacy XOR format (F-22 regression)', () => {
    const secure = encryptSessionTextSecure('same text', 'pw');
    const xor = encryptSessionText('same text', 'pw');
    expect(secure).not.toBe(xor);
    // XOR legacy không giải nổi blob AES và ngược lại.
    expect(() => decryptSessionTextSecure(xor, 'pw')).toThrow();
  });
});

describe('legacy XOR helpers (deprecated — giữ tương thích import v1)', () => {
  it('still round-trips (legacy exports trên disk)', () => {
    const encrypted = encryptSessionText('secret payload', 'pw');
    expect(decryptSessionText(encrypted, 'pw')).toBe('secret payload');
  });
});