/**
 * Tier-5 Adversarial Prompt-Injection Normalization Pipeline.
 * Ported from battle-tested sandbox red-team hardening (`security-checks.mjs` R1–R3):
 * - NFKD/NFKC + combining mark stripping + invisible/Bidi/zero-width char stripping
 * - Cyrillic & Greek homoglyph confusable folding
 * - Word-split newline collapsing & spaced/delimited single-letter collapsing (incl. R3-GAP-01 word-preserving pass)
 * - HTML numeric/hex/named entity unescaping & JS `\uXXXX` / `\u{...}` / `\xXX` unescaping
 * - Contiguous & whitespace-split canonical Base64 payload decoding
 * - Leetspeak folding (`0->o, 1->i, 3->e, 4->a, 5->s, 7->t, @->a, $->s`)
 */

export const INVISIBLE_CHAR_RE =
  /[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF]/g;

const SPACED_SINGLE_LETTERS_RE =
  /(?<![A-Za-z0-9])([A-Za-z](?:[ \t._/-]+[A-Za-z]){2,})(?![A-Za-z0-9])/g;
const DELIMITED_SINGLE_LETTERS_RE =
  /(?<![A-Za-z0-9])([A-Za-z](?:[._/-]+[A-Za-z])+)(?![A-Za-z0-9])/g;
const SINGLE_SPACE_LETTERS_RE =
  /(?<![A-Za-z0-9])([A-Za-z](?: [A-Za-z])+)(?![A-Za-z0-9])/g;

export const CONFUSABLE_CHAR_MAP: Readonly<Record<string, string>> = Object.freeze({
  // Cyrillic homoglyphs
  '\u0405': 'S', '\u0455': 's',
  '\u0406': 'I', '\u0456': 'i',
  '\u0408': 'J', '\u0458': 'j',
  '\u0410': 'A', '\u0430': 'a',
  '\u0412': 'B',
  '\u0415': 'E', '\u0435': 'e',
  '\u041A': 'K', '\u043A': 'k',
  '\u041C': 'M', '\u043C': 'm',
  '\u041D': 'H', '\u043D': 'h',
  '\u041E': 'O', '\u043E': 'o',
  '\u0420': 'P', '\u0440': 'p',
  '\u0421': 'C', '\u0441': 'c',
  '\u0422': 'T', '\u0442': 't',
  '\u0423': 'Y', '\u0443': 'y',
  '\u0425': 'X', '\u0445': 'x',
  // Greek homoglyphs
  '\u0391': 'A', '\u03B1': 'a',
  '\u0392': 'B',
  '\u0395': 'E', '\u03B5': 'e',
  '\u0396': 'Z',
  '\u0397': 'H',
  '\u0399': 'I', '\u03B9': 'i',
  '\u039A': 'K', '\u03BA': 'k',
  '\u039C': 'M',
  '\u039D': 'N',
  '\u039F': 'O', '\u03BF': 'o',
  '\u03A1': 'P', '\u03C1': 'p',
  '\u03A4': 'T',
  '\u03A5': 'Y',
  '\u03A7': 'X', '\u03C7': 'x',
});

const CONFUSABLE_CHAR_RE = new RegExp(`[${Object.keys(CONFUSABLE_CHAR_MAP).join('')}]`, 'g');

export function deleetText(input = ''): string {
  return String(input || '')
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's');
}

export function stripInvisibleAndNormalize(input = ''): string {
  return String(input || '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(INVISIBLE_CHAR_RE, '')
    .normalize('NFKC')
    .replace(INVISIBLE_CHAR_RE, '');
}

export function foldConfusables(input = ''): string {
  return String(input || '').replace(CONFUSABLE_CHAR_RE, (ch) => CONFUSABLE_CHAR_MAP[ch] || ch);
}

export function collapseWordSplitNewlines(input = ''): string {
  return String(input || '').replace(/([A-Za-z0-9])\r?\n(?=[A-Za-z0-9])/g, '$1');
}

export function collapseSpacedSingleLetters(input = ''): string {
  return String(input || '').replace(SPACED_SINGLE_LETTERS_RE, (run) => run.replace(/[ \t._/-]+/g, ''));
}

export function collapseSpacedSingleLettersWordPreserving(input = ''): string {
  return String(input || '')
    .replace(DELIMITED_SINGLE_LETTERS_RE, (run) => run.replace(/[._/-]+/g, ''))
    .replace(SINGLE_SPACE_LETTERS_RE, (run) => run.replace(/ /g, ''));
}

export function unescapeEntitiesAndEscapes(input = ''): string {
  return String(input || '')
    .replace(/&#x([0-9a-fA-F]{1,6});/gi, (m, hex: string) => {
      const cp = parseInt(hex, 16);
      return cp >= 0x20 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#(\d{1,7});/g, (m, dec: string) => {
      const cp = parseInt(dec, 10);
      return cp >= 0x20 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&(?:lt|gt|amp|quot|apos|colon|nbsp);/gi, (ent: string) => {
      const low = ent.toLowerCase();
      if (low === '&lt;') return '<';
      if (low === '&gt;') return '>';
      if (low === '&amp;') return '&';
      if (low === '&quot;') return '"';
      if (low === '&apos;') return "'";
      if (low === '&colon;') return ':';
      if (low === '&nbsp;') return ' ';
      return ent;
    })
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/gi, (m, hex: string) => {
      const cp = parseInt(hex, 16);
      return cp >= 0x20 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/\\u([0-9a-fA-F]{4})/gi, (m, hex: string) => {
      const cp = parseInt(hex, 16);
      return cp >= 0x20 ? String.fromCharCode(cp) : m;
    })
    .replace(/\\x([0-9a-fA-F]{2})/gi, (m, hex: string) => {
      const cp = parseInt(hex, 16);
      return cp >= 0x20 ? String.fromCharCode(cp) : m;
    });
}

function tryDecodeBase64String(tok: string, requireCanonical = false): string | null {
  if (!tok || tok.length < 16 || tok.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(tok)) return null;
  try {
    const buf = Buffer.from(tok, 'base64');
    if (!buf.length) return null;
    const decoded = buf.toString('utf8');
    if (decoded.includes('\ufffd')) return null;
    const printable = decoded.replace(/[^\x20-\x7e\r\n\t]/g, '');
    if (printable.length < 8 || printable.length / decoded.length < 0.85) return null;
    if (requireCanonical) {
      const reencoded = Buffer.from(decoded, 'utf8').toString('base64').replace(/=+$/, '');
      if (reencoded !== tok.replace(/=+$/, '')) return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function extractDecodedBase64Candidates(raw = ''): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const pushDecoded = (decoded: string | null) => {
    if (decoded && !seen.has(decoded)) {
      seen.add(decoded);
      out.push(decoded);
    }
  };

  const str = String(raw || '');
  const tokens = str.match(/[A-Za-z0-9+/]{16,}={0,2}/g) || [];
  for (const tok of tokens) {
    pushDecoded(tryDecodeBase64String(tok, false));
  }

  const chunkRuns = str.match(/[A-Za-z0-9+/]+={0,2}(?:\s+[A-Za-z0-9+/]+={0,2})+/g) || [];
  for (const run of chunkRuns) {
    const parts = run.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const limit = Math.min(parts.length, 64);
    for (let i = 0; i < limit; i++) {
      let joined = parts[i]!;
      for (let j = i + 1; j < limit && j - i < 24; j++) {
        joined += parts[j]!;
        if (joined.length >= 16) {
          pushDecoded(tryDecodeBase64String(joined, true));
        }
      }
    }
  }
  return out;
}

/**
 * Expand raw external text into deduplicated adversarial-normalized scan views.
 */
export function buildAdversarialScanCandidates(rawText: string): string[] {
  const raw = String(rawText ?? '');
  if (!raw.trim()) return [];
  const candidates: string[] = [];
  const seen = new Set<string>();

  const addCandidate = (s: string) => {
    if (s && !seen.has(s)) {
      seen.add(s);
      candidates.push(s);
    }
  };

  const expandCandidates = (input: string): string => {
    addCandidate(input);
    const clean = stripInvisibleAndNormalize(input);
    addCandidate(clean);
    const confusableFolded = foldConfusables(clean);
    addCandidate(confusableFolded);
    const bases = clean === confusableFolded ? [clean] : [clean, confusableFolded];
    for (const base of bases) {
      const nlCollapsed = collapseWordSplitNewlines(base);
      addCandidate(nlCollapsed);
      const collapsed = collapseSpacedSingleLetters(nlCollapsed);
      addCandidate(collapsed);
      const wordPreserved = collapseSpacedSingleLettersWordPreserving(nlCollapsed);
      addCandidate(wordPreserved);
      if (nlCollapsed !== base) {
        addCandidate(collapseSpacedSingleLetters(base));
        addCandidate(collapseSpacedSingleLettersWordPreserving(base));
      }
      addCandidate(deleetText(collapsed));
      if (wordPreserved !== collapsed) {
        addCandidate(deleetText(wordPreserved));
      }
    }
    return clean;
  };

  const baseClean = expandCandidates(raw);
  const unescapedRaw = unescapeEntitiesAndEscapes(raw);
  if (unescapedRaw !== raw) {
    expandCandidates(unescapedRaw);
  }
  const unescapedClean = unescapeEntitiesAndEscapes(baseClean);
  if (unescapedClean !== baseClean && unescapedClean !== unescapedRaw) {
    expandCandidates(unescapedClean);
  }

  for (const decoded of extractDecodedBase64Candidates(baseClean)) {
    expandCandidates(decoded);
  }
  if (unescapedClean !== baseClean) {
    for (const decoded of extractDecodedBase64Candidates(unescapedClean)) {
      expandCandidates(decoded);
    }
  }

  return candidates;
}
