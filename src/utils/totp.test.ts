import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  generateTotpSecret,
  generateTotpToken,
  verifyTotpToken,
} from './totp';

describe('TOTP 2FA Utilities', () => {
  it('encodes and decodes base32 symmetrically', () => {
    const raw = Buffer.from('12345678901234567890');
    const encoded = base32Encode(raw);
    assert.equal(encoded, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    assert.deepEqual(base32Decode(encoded), raw);
  });

  it('matches RFC 6238 SHA1 test vector at T=59s', () => {
    const rfcSecret = base32Encode(Buffer.from('12345678901234567890'));
    const code = generateTotpToken(rfcSecret, 59_000);
    // RFC 6238 8-digit vector is 94287082 -> last 6 digits 287082
    assert.equal(code, '287082');
  });

  it('verifies valid tokens within +/- 1 time window and rejects invalid codes', () => {
    const secret = generateTotpSecret();
    const now = 1_750_000_000_000;
    const current = generateTotpToken(secret, now);
    const previous = generateTotpToken(secret, now - 30_000);

    assert.equal(verifyTotpToken(secret, current, 1, now), true);
    assert.equal(verifyTotpToken(secret, previous, 1, now), true);
    assert.equal(verifyTotpToken(secret, '000000', 1, now) && current !== '000000', false);
    assert.equal(verifyTotpToken(secret, 'abc123', 1, now), false);

    const uri = buildOtpAuthUri({ secret, accountName: 'admin@tinneysworld.com' });
    assert.ok(uri.startsWith('otpauth://totp/'));
    assert.ok(uri.includes(secret));
  });
});
