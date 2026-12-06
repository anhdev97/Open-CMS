import { randomBytes, randomInt } from 'node:crypto';
import { sha256 } from '../security/crypto';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const PATTERN = /^occ_([a-z0-9]{8})_([A-Za-z0-9_-]{43})$/;

/** SHA-256 hex of the secret part (the only thing stored). */
export const hashSecret = (secret: string): string => sha256(secret);

/** `occ_<8 [a-z0-9]>_<32 random bytes, base64url>`; the prefix is the unique lookup handle. */
export function generateApiKey(): { token: string; prefix: string; secretHash: string } {
  let prefix = '';
  for (let i = 0; i < 8; i++) prefix += ALPHABET[randomInt(ALPHABET.length)];
  const secret = randomBytes(32).toString('base64url');
  return { token: `occ_${prefix}_${secret}`, prefix, secretHash: hashSecret(secret) };
}

export function parseApiKey(raw: string): { prefix: string; secret: string } | null {
  const m = PATTERN.exec(raw);
  return m ? { prefix: m[1], secret: m[2] } : null;
}
