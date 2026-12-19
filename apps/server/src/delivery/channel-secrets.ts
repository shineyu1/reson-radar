/**
 * Static at-rest encryption for sensitive fields inside `user_delivery_channels.config_json`.
 * - AES-256-GCM with a key derived from `DELIVERY_CREDENTIAL_KEY` (optional env var).
 * - Encrypted values carry an `enc:v1:<iv>:<tag>:<ciphertext>` prefix (base64 parts).
 * - Backward compatible:
 *   · Existing plaintext values are read verbatim.
 *   · When no key is configured, writes remain plaintext (zero functional breakage).
 *   · Encrypted values without the matching key decrypt to '' (fail-closed, delivery never crashes).
 * - Never logs or echoes plaintext credentials.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const DELIVERY_CREDENTIAL_KEY_ENV = 'DELIVERY_CREDENTIAL_KEY';
export const ENCRYPTED_VALUE_PREFIX = 'enc:v1:';
export const SENSITIVE_CHANNEL_CONFIG_FIELDS = Object.freeze(['webhook_url', 'secret', 'bot_token'] as const);

type EnvMap = Record<string, string | undefined>;

function resolveEncryptionKey(env: EnvMap | undefined): Buffer | null {
  const raw = String((env ?? process.env)[DELIVERY_CREDENTIAL_KEY_ENV] ?? '').trim();
  if (!raw) return null;
  return crypto.createHash('sha256').update(`reson:delivery-channel-config:v1:${raw}`).digest();
}

export function isEncryptedSecretValue(raw: unknown): boolean {
  return typeof raw === 'string' && raw.startsWith(ENCRYPTED_VALUE_PREFIX);
}

export function encryptSecretValue(plain: unknown, env: EnvMap | undefined = process.env): string {
  const str = String(plain ?? '');
  if (!str || isEncryptedSecretValue(str)) return str;
  const key = resolveEncryptionKey(env);
  if (!key) return str;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENCRYPTED_VALUE_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptSecretValue(raw: unknown, env: EnvMap | undefined = process.env): string {
  const str = String(raw ?? '');
  if (!str) return '';
  if (!isEncryptedSecretValue(str)) return str;
  const key = resolveEncryptionKey(env);
  if (!key) return '';
  const parts = str.slice(ENCRYPTED_VALUE_PREFIX.length).split(':');
  if (parts.length !== 3) return '';
  try {
    const [ivB64, tagB64, cipherB64] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64!, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(cipherB64!, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return '';
  }
}

export function parseChannelConfigRaw(rawJson: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(rawJson ?? ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Reads a channel config JSON and transparently decrypts sensitive credential fields. */
export function readChannelConfig(rawJson: unknown, env: EnvMap | undefined = process.env): Record<string, unknown> {
  const cfg = { ...parseChannelConfigRaw(rawJson) };
  for (const field of SENSITIVE_CHANNEL_CONFIG_FIELDS) {
    if (cfg[field] !== undefined && cfg[field] !== null) {
      cfg[field] = decryptSecretValue(cfg[field], env);
    }
  }
  return cfg;
}

/** Serializes a channel config and encrypts sensitive fields when a key is configured. */
export function writeChannelConfigJson(config: Record<string, unknown>, env: EnvMap | undefined = process.env): string {
  const out: Record<string, unknown> = { ...config };
  for (const field of SENSITIVE_CHANNEL_CONFIG_FIELDS) {
    if (typeof out[field] === 'string') {
      out[field] = encryptSecretValue(out[field], env);
    }
  }
  return JSON.stringify(out);
}

/**
 * Idempotent one-way migration: encrypts any remaining plaintext credential fields in place.
 * Appends updates only (`UPDATE`), never deletes rows. No-op when no encryption key is configured.
 */
export function migrateUserDeliveryChannelSecrets(
  appDb: DatabaseSync,
  env: EnvMap | undefined = process.env,
): { scanned: number; migrated: number } {
  if (!resolveEncryptionKey(env)) return { scanned: 0, migrated: 0 };
  let rows: Array<{ id?: string; config_json?: string }> = [];
  try {
    rows = appDb.prepare(`SELECT id, config_json FROM user_delivery_channels ORDER BY id ASC`).all() as Array<{
      id?: string;
      config_json?: string;
    }>;
  } catch {
    return { scanned: 0, migrated: 0 };
  }
  const updateStmt = appDb.prepare(`UPDATE user_delivery_channels SET config_json = ?, updated_at = ? WHERE id = ?`);
  const nowIso = new Date().toISOString();
  let migrated = 0;
  for (const row of rows) {
    if (!row?.id) continue;
    const raw = parseChannelConfigRaw(row.config_json);
    const next: Record<string, unknown> = { ...raw };
    let changed = false;
    for (const field of SENSITIVE_CHANNEL_CONFIG_FIELDS) {
      const value = raw[field];
      if (typeof value === 'string' && value.trim() && !isEncryptedSecretValue(value)) {
        next[field] = encryptSecretValue(value, env);
        changed = true;
      }
    }
    if (!changed) continue;
    updateStmt.run(JSON.stringify(next), nowIso, row.id);
    migrated += 1;
  }
  return { scanned: rows.length, migrated };
}
