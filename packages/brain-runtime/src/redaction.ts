/**
 * Strict Secret Redaction Utilities.
 * Guarantees zero raw API keys (sk-...), Bearer tokens, GitHub tokens, or private keys
 * can ever leak into logs, errors, DB rows, or brain outputs.
 */

const SK_KEY_RE = /sk-[A-Za-z0-9_-]+/g;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._+/=-]{6,}/gi;
const GITHUB_TOKEN_RE = /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}\b|\bgithub_pat_[A-Za-z0-9_]{16,}\b/g;
const QUERY_SECRET_RE = /([?&](?:api_?key|token|secret|key)=)[^&\s"'<>]+/gi;
const PEM_KEY_RE = /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE\s+KEY-----[\s\S]*?-----END\s+(?:[A-Z0-9 ]+\s+)?PRIVATE\s+KEY-----/gi;
const HEX_64_KEY_RE = /\b(?:0x)?[0-9a-fA-F]{64}\b/g;

export function redactSecrets(input: unknown): string {
  let text: string;
  if (typeof input === 'string') {
    text = input;
  } else if (input instanceof Error) {
    text = input.message || String(input);
  } else {
    try {
      text = JSON.stringify(input ?? '');
    } catch {
      text = String(input ?? '');
    }
  }

  return text
    .replace(PEM_KEY_RE, '[REDACTED_PRIVATE_KEY]')
    .replace(SK_KEY_RE, 'sk-***REDACTED***')
    .replace(BEARER_RE, '$1***REDACTED***')
    .replace(GITHUB_TOKEN_RE, 'gh_***REDACTED***')
    .replace(QUERY_SECRET_RE, '$1***REDACTED***')
    .replace(HEX_64_KEY_RE, (m) => (m.startsWith('0x') ? '0x***REDACTED_64HEX***' : '***REDACTED_64HEX***'));
}

export function redactError(err: unknown, maxLen = 400): string {
  const msg = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  return redactSecrets(msg).slice(0, maxLen);
}

export function containsRawSecretKey(text: string): boolean {
  const s = String(text || '');
  SK_KEY_RE.lastIndex = 0;
  GITHUB_TOKEN_RE.lastIndex = 0;
  return SK_KEY_RE.test(s) || GITHUB_TOKEN_RE.test(s);
}
