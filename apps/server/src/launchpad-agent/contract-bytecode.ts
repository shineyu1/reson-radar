/**
 * EVM Bytecode UTF-8/PUSH32 Extractor, LaunchProtocol Metadata Parser & Noise Filter.
 * Zero private keys, zero network calls.
 */

const BOILERPLATE_RE =
  /erc1967|ownable|initializable|reentrancyguard|safeerc20|accesscontrol|uupsupgradeable|upgradeablebeacon|pausable|strings:\s*hex length|hex length insufficient|address:|delegatecall|active proxy|low-level|non-contract|insufficient balance|zero address|not the owner|not initialized|already initialized|is not uups|proxiableuuid|erc20 operation|\bsolc\b|dsolc|ipfs|dipfs|bzzr|cbor|^ddress|^ow-level|^ate call|^ailed/i;

const GENERIC_WORDS_RE =
  /^(bytes|string|uint\d*|int\d*|bool|address|stats|projects|true|false|error|admin|owner|token|amount|value|index)$/i;

const JUNK_CHAR_RE = /[`{}|~\\^[\]<>?$@#%*=]/;
const REPEAT_CHAR_RE = /(.)\1{3,}/;
const DOT_NS_RE = /^[a-zA-Z][a-zA-Z0-9-]{1,20}\.[a-zA-Z][a-zA-Z0-9_]{2,40}$/;
const TAG_VERSION_RE = /^[a-zA-Z]{2,12}-v\d+$/i;
const CLEAN_IDENT_RE = /^[a-zA-Z][a-zA-Z0-9_-]{3,48}$/;
const PRODUCT_SUFFIX_RE =
  /\b([A-Z][a-zA-Z0-9]{1,22}(?:Pad|Vault|Swap|Arena|Dex|Fun|Fi|Protocol|Launcher|Market|Club))\b/;

export interface LaunchProtocolMeta {
  titleZh: string | null;
  titleEn: string | null;
  summaryZh: string | null;
  summaryEn: string | null;
}

/** Rejects EVM opcode gibberish (e.g. mWPa., WaBjaC, aCuWaC(a, jW_a8, WPPPP, dipfsX", dsolcC) and OZ boilerplate. */
export function isMeaningfulString(raw: string): boolean {
  const s = raw.trim();
  if (s.length < 4) return false;
  if (s.includes('\ufffd') || REPEAT_CHAR_RE.test(s)) return false;
  if (JUNK_CHAR_RE.test(s)) return false;
  if (/^(0x)?[0-9a-f]+$/i.test(s)) return false;
  if (BOILERPLATE_RE.test(s) || GENERIC_WORDS_RE.test(s)) return false;

  const hasCjk = /[\u4e00-\u9fff]{2,}/.test(s);
  if (hasCjk) return true;

  if (!s.includes(' ')) {
    if (DOT_NS_RE.test(s) || TAG_VERSION_RE.test(s)) return true;
    if (!CLEAN_IDENT_RE.test(s)) return false;
    // Require >= 3 consecutive lowercase letters to reject mixed-case opcode fragments like WaBjaC / aCuWaC / jW_a8
    if (!/[a-z]{3,}/.test(s)) return false;
    // Reject fragments with excessive uppercase transitions inside short words (e.g., WaBjaC)
    const upperCount = (s.match(/[A-Z]/g) || []).length;
    if (s.length <= 10 && upperCount >= 4 && !/^[A-Z0-9_-]+$/.test(s)) return false;
    return true;
  }

  const realWords = s.split(/\s+/).filter((w) => /[a-z]{3,}|[\u4e00-\u9fff]{2,}/.test(w) || /^[A-Z0-9_-]{3,}$/.test(w));
  return realWords.length >= 2 && s.length >= 10;
}

function scoreBusinessString(s: string): number {
  let score = 0;
  if (/[\u4e00-\u9fff]/.test(s)) score += 65;
  if (s.includes(' ') && s.length >= 25) score += 50;
  if (DOT_NS_RE.test(s) || TAG_VERSION_RE.test(s)) score += 45;
  if (/[a-z][A-Z]/.test(s)) score += 25;
  if (s.length >= 10) score += 10;
  if (/^ABI-encoded/i.test(s)) score -= 5;
  return score;
}

function isValidUtf8Buffer(b: Buffer): boolean {
  if (b.length === 0) return false;
  const decoded = b.toString('utf8');
  if (decoded.includes('\ufffd')) return false;
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** Collects raw PUSH32-stitched UTF-8 segments and printable UTF-8 data runs from EVM bytecode. */
function collectRawUtf8Segments(hexCode: string): { stitchedPush: string[]; rawUtf8Runs: string[] } {
  if (!hexCode) return { stitchedPush: [], rawUtf8Runs: [] };
  const buf = Buffer.from(hexCode.replace(/^0x/i, ''), 'hex');
  if (buf.length === 0) return { stitchedPush: [], rawUtf8Runs: [] };

  const pushChunks: Array<{ pos: number; raw: Buffer; full32: boolean }> = [];
  for (let i = 0; i < buf.length; ) {
    const op = buf[i]!;
    if (op >= 0x60 && op <= 0x7f) {
      const n = op - 0x5f;
      const slice = buf.subarray(i + 1, i + 1 + n);
      let end = slice.length;
      while (end > 0 && slice[end - 1] === 0) end -= 1;
      const trimmed = slice.subarray(0, end);
      if (trimmed.length >= 4) {
        pushChunks.push({ pos: i, raw: Buffer.from(trimmed), full32: n === 32 && end === 32 });
      }
      i += 1 + n;
    } else {
      i += 1;
    }
  }

  // Group and concatenate consecutive PUSH32 raw buffers BEFORE decoding UTF-8 so split CJK bytes reassemble cleanly.
  const groups: Buffer[][] = [];
  for (let idx = 0; idx < pushChunks.length; idx += 1) {
    const chunk = pushChunks[idx]!;
    const prev = idx > 0 ? pushChunks[idx - 1] : undefined;
    if (groups.length > 0 && prev && prev.full32 && chunk.pos - prev.pos <= 64) {
      groups[groups.length - 1]!.push(chunk.raw);
    } else {
      groups.push([chunk.raw]);
    }
  }
  const stitchedPush: string[] = [];
  for (const g of groups) {
    const combined = Buffer.concat(g);
    if (isValidUtf8Buffer(combined)) {
      stitchedPush.push(combined.toString('utf8'));
    }
  }

  // Pass B: scan raw buffer for UTF-8 runs (supports both ASCII and multi-byte CJK in data sections)
  const rawUtf8Runs: string[] = [];
  const fullUtf8 = buf.toString('utf8');
  const utf8Matches = fullUtf8.match(/[\x20-\x7e\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]{4,}/g) || [];
  for (const m of utf8Matches) {
    if (!m.includes('\ufffd')) rawUtf8Runs.push(m.trim());
  }

  return { stitchedPush, rawUtf8Runs };
}

/** Extracts titleZh/titleEn/summaryZh/summaryEn from launchProtocol() or factory bytecode JSON literals. */
export function extractLaunchProtocolMetadata(hexCode: string): LaunchProtocolMeta {
  const { stitchedPush, rawUtf8Runs } = collectRawUtf8Segments(hexCode);
  const blob = [...stitchedPush, ...rawUtf8Runs].join('\n');
  const pickField = (key: string): string | null => {
    const re = new RegExp(`"${key}"\\s*:\\s*"([^"\\r\\n]{1,220})"`);
    const m = blob.match(re);
    const val = m?.[1]?.trim();
    return val && !val.includes('\ufffd') ? val : null;
  };
  return {
    titleZh: pickField('titleZh'),
    titleEn: pickField('titleEn'),
    summaryZh: pickField('summaryZh'),
    summaryEn: pickField('summaryEn'),
  };
}

/** Extracts clean business strings from EVM bytecode (PUSH32 UTF-8 stitching + filtered data fallback). */
export function extractBusinessStringsFromBytecode(hexCode: string): string[] {
  const { stitchedPush, rawUtf8Runs } = collectRawUtf8Segments(hexCode);
  const cleanPush = stitchedPush.map((s) => s.trim()).filter(isMeaningfulString);
  const cleanRaw = rawUtf8Runs.filter((r) => {
    if (!isMeaningfulString(r)) return false;
    return !cleanPush.some((p) => p.includes(r) || p.includes(r.slice(1)));
  });

  const seenLower = new Set<string>();
  const unique: string[] = [];
  for (const item of [...cleanPush, ...cleanRaw]) {
    const trimmed = item.slice(0, 200);
    const key = trimmed.toLowerCase();
    if (seenLower.has(key)) continue;
    seenLower.add(key);
    unique.push(trimmed);
  }
  return unique.sort((a, b) => scoreBusinessString(b) - scoreBusinessString(a)).slice(0, 15);
}

export function inferProductAndDescription(
  strings: string[],
  knownDeployerApp?: string | null,
  protoMeta?: LaunchProtocolMeta
): { productName: string | null; descriptionSentence: string | null } {
  let productName: string | null = null;
  for (const s of strings) {
    const m = s.match(PRODUCT_SUFFIX_RE);
    if (m?.[1]) {
      productName = m[1];
      break;
    }
  }
  if (!productName) {
    for (const s of strings) {
      const dot = s.match(/^([a-zA-Z][a-zA-Z0-9-]{1,20})\.(?:admin|adminOut|core|factory|vault|topUpLiquidity|[a-zA-Z][a-zA-Z0-9_]{2,})/i);
      if (dot?.[1] && !/^(strings|address|console|abi)$/i.test(dot[1])) {
        productName = dot[1];
        break;
      }
    }
  }
  if (!productName && knownDeployerApp) {
    productName = knownDeployerApp;
  }
  if (!productName && (protoMeta?.titleZh || protoMeta?.titleEn)) {
    productName = protoMeta.titleZh || protoMeta.titleEn;
  }

  const sentences = strings.filter((s) => (s.includes(' ') && s.length >= 25) || /[\u4e00-\u9fff]{6,}/.test(s));
  const nonAbi = sentences.find((s) => !/^ABI-encoded/i.test(s));
  const descriptionSentence = protoMeta?.summaryZh || protoMeta?.summaryEn || nonAbi || sentences[0] || null;
  return { productName, descriptionSentence };
}
