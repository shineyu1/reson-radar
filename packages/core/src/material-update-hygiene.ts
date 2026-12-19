/**
 * Reson V2.3 — Material Update Signal Hygiene & Safe Reason Formatting SSOT (`<= 110L`).
 * Shared across `packages/db` (`project-transition-repo.ts`), `apps/server`
 * (`project-material-update.ts`, `v23-entity-ssot-cleanup.ts`), and tests.
 */

export const INTERNAL_SYSTEM_ACTORS_RE =
  /(?:bootstrap|cleanup|rescue|backfill|migration|reconcile|wave\d+|v2[0-9]_|self[_-]?heal|seed|hygiene|system_reclass)/i;

export const INTERNAL_SYSTEM_REASON_RE =
  /(?:Wave\s*\d|新发射台首波豁免|存量体检捞回|自动回捞|幂等清理|发射台纯度清洗|实体纯度清洗|校准发现页展示字段|首波豁免|高召回直通|v2[0-9]_|启动引导|历史误杀)/i;

export function isInternalSystemActor(actor?: string | null): boolean {
  const s = String(actor || '').trim();
  return Boolean(s && INTERNAL_SYSTEM_ACTORS_RE.test(s));
}

export function isInternalSystemReason(reasonZh?: string | null): boolean {
  const s = String(reasonZh || '').trim();
  return Boolean(s && INTERNAL_SYSTEM_REASON_RE.test(s));
}

export function isInternalSystemTransition(actor?: string | null, reasonZh?: string | null): boolean {
  return isInternalSystemActor(actor) || isInternalSystemReason(reasonZh);
}

const VERDICT_GRADE_RANK: Readonly<Record<string, number>> = {
  S: 4,
  A: 3,
  B: 2,
  PENDING: 1,
  C: 0,
  REJECT: -1,
};

const DOWNGRADE_REASON_RE =
  /(?:降级|下调|退回观察|移出精选|\b(?:downgrad(?:e|ed|ing)|demot(?:e|ed|ing))\b|(?:^|[^A-Za-z])S\s*(?:→|->|=>|降(?:至|到)?)\s*[ABC](?:$|[^A-Za-z])|(?:^|[^A-Za-z])A\s*(?:→|->|=>|降(?:至|到)?)\s*[BC](?:$|[^A-Za-z])|(?:^|[^A-Za-z])B\s*(?:→|->|=>|降(?:至|到)?)\s*C(?:$|[^A-Za-z])|(?:→|->|=>)\s*REJECT\b)/i;

/**
 * Returns `true` when a `project_state_transitions` row or persisted material-update reason
 * represents a grade downgrade or non-upgrade (e.g. `A -> B`, `S -> A`, `B -> REJECT`).
 * Downgrades must NEVER trigger Inbox Zero golden resurface banners!
 */
export function isDowngradeMaterialReason(reasonZh?: string | null): boolean {
  const s = String(reasonZh || '').trim();
  return Boolean(s && DOWNGRADE_REASON_RE.test(s));
}

export function isDowngradeVerdictTransition(input: {
  transitionType?: string | null;
  fromValue?: string | null;
  toValue?: string | null;
  reasonZh?: string | null;
}): boolean {
  if (isDowngradeMaterialReason(input.reasonZh)) return true;
  const tt = String(input.transitionType || '').trim().toLowerCase();
  if (tt !== 'verdict_change') return false;
  const fromKey = String(input.fromValue || '').trim().toUpperCase();
  const toKey = String(input.toValue || '').trim().toUpperCase();
  if (fromKey in VERDICT_GRADE_RANK && toKey in VERDICT_GRADE_RANK) {
    return VERDICT_GRADE_RANK[toKey]! <= VERDICT_GRADE_RANK[fromKey]!;
  }
  return false;
}

const TOKEN_BOUNDARY_RE = /[，,。；;、\s：:）)\]]/;
const ATOMIC_DATE_OR_NUM_RE = /\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?|\d+(?:\.\d+)?%?/g;

/**
 * Formats a user-facing `material_update_reason_zh` cleanly up to `maxLen` (default 40 chars):
 * - Never slices through the middle of a `YYYY-MM-DD` date or numeric/decimal token.
 * - Prefers natural Chinese/ASCII punctuation boundaries when trimming.
 * - Strips trailing dangling colons, dashes, or partial date stubs.
 */
export function formatMaterialUpdateReasonZh(
  raw: string | null | undefined,
  maxLen = 40,
  fallback = '阶段跃升/关键动态',
): string {
  const limit = Math.max(12, Math.floor(maxLen));
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return fallback;
  if (clean.length <= limit) return clean;

  // Find atomic date/number spans so we never slice inside one.
  let cutPos = limit;
  ATOMIC_DATE_OR_NUM_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ATOMIC_DATE_OR_NUM_RE.exec(clean)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (start < cutPos && end > cutPos) {
      cutPos = start;
      break;
    }
  }

  let candidate = clean.slice(0, cutPos);

  // If we cut in the middle of a clause, back up to the nearest punctuation boundary
  // provided it keeps at least half the budget (avoids overly tiny stubs).
  if (cutPos < clean.length && !TOKEN_BOUNDARY_RE.test(clean[cutPos] || '')) {
    const minKeep = Math.floor(limit * 0.45);
    let lastBoundary = -1;
    for (let i = candidate.length - 1; i >= minKeep; i -= 1) {
      if (TOKEN_BOUNDARY_RE.test(candidate[i] || '')) {
        lastBoundary = i;
        break;
      }
    }
    if (lastBoundary >= minKeep) {
      candidate = candidate.slice(0, lastBoundary);
    }
  }

  // Strip trailing partial date fragments (e.g. "2026-" / "2026-12-") or dangling separators
  candidate = candidate
    .replace(/\s*\d{4}[-/.]\d{0,2}[-/.]?$/, '')
    .replace(/[：:，,、\-—–/(（【[\s]+$/, '')
    .trim();

  if (!candidate) {
    return clean.slice(0, limit).replace(/[：:，,、\-—–/(（【[\s]+$/, '').trim() || fallback;
  }
  return candidate;
}
