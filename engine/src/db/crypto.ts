import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** An encrypted secret as stored in the database (agent_keys). */
export interface SealedSecret {
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

/** KEY_ENCRYPTION_SECRET: 32 bytes as 64 hex characters (openssl rand -hex 32). */
export function parseKeySecret(hex: string | undefined): Buffer {
  if (hex === undefined) throw new Error('KEY_ENCRYPTION_SECRET is required with DATABASE_URL (64 hex characters: openssl rand -hex 32)');
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('KEY_ENCRYPTION_SECRET must be 64 hex characters (32 bytes: openssl rand -hex 32)');
  return Buffer.from(hex, 'hex');
}

/**
 * AES-256-GCM with a fresh 12-byte IV. `aad` (the row's scope and name) binds the ciphertext to its row: a ciphertext
 * copied to another row does not decrypt.
 */
export function sealSecret(secret: Buffer, aad: string, plaintext: string): SealedSecret {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', secret, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return { iv, tag: c.getAuthTag(), ciphertext };
}

/** Throws when the secret is wrong or the row was tampered with. */
export function openSecret(secret: Buffer, aad: string, box: SealedSecret): string {
  const d = createDecipheriv('aes-256-gcm', secret, box.iv);
  d.setAAD(Buffer.from(aad, 'utf8'));
  d.setAuthTag(box.tag);
  return Buffer.concat([d.update(box.ciphertext), d.final()]).toString('utf8');
}
