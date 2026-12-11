import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSuperAdminMutableAllowed,
  decryptSecret,
  encryptSecret,
  hashPassword,
  isSafeExternalUrl,
  sanitizeNoSqlInput,
  verifyHmacSignature,
  generateHmacSignature,
  verifyPassword,
} from './security';

test('hashes and verifies passwords with scrypt timing-safe check', () => {
  const hashed = hashPassword('TinneyStrongPass!2026');
  assert.equal(verifyPassword('TinneyStrongPass!2026', hashed), true);
  assert.equal(verifyPassword('WrongPassword', hashed), false);
});

test('encrypts and decrypts API secrets via AES-256-GCM', () => {
  const cipher = encryptSecret('secret-steadfast-key-999');
  assert.notEqual(cipher, 'secret-steadfast-key-999');
  assert.equal(decryptSecret(cipher), 'secret-steadfast-key-999');
});

test('strips NoSQL operator keys and prototype pollution keys', () => {
  const dirty = {
    email: 'test@example.com',
    password: { $gt: '' },
    nested: { 'user.role': 'admin', safe: 123 },
  };
  const clean = sanitizeNoSqlInput(dirty) as Record<string, unknown>;
  assert.equal(clean.email, 'test@example.com');
  assert.deepEqual(clean.password, {});
  assert.deepEqual(clean.nested, { safe: 123 });
});

test('blocks SSRF internal hosts and verifies HMAC signatures', () => {
  assert.equal(isSafeExternalUrl('http://127.0.0.1:8080/admin'), false);
  assert.equal(isSafeExternalUrl('http://169.254.169.254/latest/meta-data'), false);
  assert.equal(isSafeExternalUrl('https://api.steadfast.com/v1/order'), true);

  const sig = generateHmacSignature('{"order":"TW-1001"}', 'webhook-secret');
  assert.equal(verifyHmacSignature('{"order":"TW-1001"}', sig, 'webhook-secret'), true);
  assert.equal(verifyHmacSignature('{"order":"TW-1002"}', sig, 'webhook-secret'), false);
});

test('protects super admin from deletion or role downgrade', () => {
  const guard = assertSuperAdminMutableAllowed({ role: 'super_admin', isProtectedSuperAdmin: true });
  assert.equal(guard.allowed, false);
  assert.equal(guard.reason, 'SUPER_ADMIN_PROTECTED');
});
