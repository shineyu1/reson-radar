/**
 * Reson V3 Wave 2B — Pure, Order-Independent Discover Filter & Navigation SSOT.
 * Implements Constitution V3 Section 4 (5 navigation/filter rules):
 * 1. First open -> `selected` + `inbox_mode=pending` + `sort=recommend`.
 * 2. Click 「全部」 -> `all` + `inbox_mode=all` + `sort=first_observed`.
 * 3. Click chain or category from home -> view all frontend items in that range
 *    (`tab=all` + `inbox_mode=all`, launchpad defaults `sort=first_observed`);
 *    order-independent (BSC then Launchpad === Launchpad then BSC).
 * 4. Switch back to 「精选早鸟」 -> preserve chains, category, q, and more filters.
 * 5. Click 「清空筛选」 -> remove chains, category, q, and more filters while preserving `selected/all` scope.
 */

import type {
  DiscoverQuery,
  InboxMode,
  V3DiscoverCategory,
  V3DiscoverScope,
  V3DiscoverSort,
  V3FirstObservedDays,
  V3LaunchTimingStatus,
  V3RatingFilter,
  V3RiskFilter,
  V3SignalSourceFilter,
} from '../types/api';
import {
  V3_OBSERVED_DAYS_OPTIONS,
  V3_RISK_OPTIONS,
  V3_SIGNAL_SOURCE_OPTIONS,
  V3_SORT_OPTIONS,
  V3_STAGE_OPTIONS,
  V3_TOP_NAV_TABS,
} from './v3-discover-options';

export {
  V3_OBSERVED_DAYS_OPTIONS,
  V3_RISK_OPTIONS,
  V3_SIGNAL_SOURCE_OPTIONS,
  V3_SORT_OPTIONS,
  V3_STAGE_OPTIONS,
  V3_TOP_NAV_TABS,
};

export interface V3DiscoverFilterState {
  scope: V3DiscoverScope;
  inboxMode: InboxMode;
  category: V3DiscoverCategory | null;
  chains: string[];
  stages: V3LaunchTimingStatus[];
  sort: V3DiscoverSort;
  q: string;
  mechanism: boolean;
  earlyMeme: boolean;
  hasFunding: boolean;
  signalSources: V3SignalSourceFilter[];
  ratings: V3RatingFilter[];
  risks: V3RiskFilter[];
  firstObservedDays: V3FirstObservedDays | null;
  publicAccessOnly: boolean;
  includeUnknownAccess: boolean;
}

function normSlugList(list: ReadonlyArray<string>): string[] {
  return Array.from(
    new Set(list.map((s) => String(s || '').trim().toLowerCase()).filter((s) => s && s !== 'all')),
  ).sort();
}

function toggleItem<T extends string>(list: ReadonlyArray<T>, value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export function createInitialV3DiscoverState(): V3DiscoverFilterState {
  return {
    scope: 'selected',
    inboxMode: 'pending',
    category: null,
    chains: [],
    stages: [],
    sort: 'recommend',
    q: '',
    mechanism: false,
    earlyMeme: false,
    hasFunding: false,
    signalSources: [],
    ratings: [],
    risks: [],
    firstObservedDays: null,
    publicAccessOnly: false,
    includeUnknownAccess: false,
  };
}

function isFreshHomeDefault(state: V3DiscoverFilterState): boolean {
  return (
    state.scope === 'selected' &&
    state.category === null &&
    state.chains.length === 0 &&
    !state.q.trim()
  );
}

/** Pure scope-group active predicate: strictly single-select between selected and all, independent of category. */
export function isV3ScopeActive(
  state: Pick<V3DiscoverFilterState, 'scope'>,
  scope: V3DiscoverScope,
): boolean {
  return state.scope === scope;
}

/** Pure category-group active predicate: strictly reflects active category underline. */
export function isV3CategoryActive(
  state: Pick<V3DiscoverFilterState, 'category'>,
  category: V3DiscoverCategory,
): boolean {
  return state.category === category;
}

/** Rule 2 & Rule 4: Switch between 精选早鸟 and 全部 while preserving orthogonal filters. */
export function applyV3SelectScope(
  state: V3DiscoverFilterState,
  nextScope: V3DiscoverScope,
): V3DiscoverFilterState {
  if (nextScope === 'all') {
    return {
      ...state,
      scope: 'all',
      inboxMode: 'all',
      sort: 'first_observed',
    };
  }
  return {
    ...state,
    scope: 'selected',
    inboxMode: state.inboxMode === 'all' ? 'pending' : state.inboxMode,
    sort: state.category === 'meme_launchpad' ? 'first_observed' : 'recommend',
  };
}

/** Module 3: Jump from Selected empty search directly to All scope while keeping search keyword q. */
export function applyV3SearchInAllScope(state: V3DiscoverFilterState): V3DiscoverFilterState {
  return {
    ...state,
    scope: 'all',
    inboxMode: 'all',
    sort: 'first_observed',
  };
}

/** Rule 3: Selecting category from home opens all frontend items in that range; order-independent. */
export function applyV3SelectCategory(
  state: V3DiscoverFilterState,
  category: V3DiscoverCategory | null,
): V3DiscoverFilterState {
  const nextCategory = state.category === category ? null : category;
  if (!nextCategory) {
    return {
      ...state,
      category: null,
      sort: state.scope === 'selected' ? 'recommend' : state.sort,
    };
  }
  const expandToAll = isFreshHomeDefault(state) || state.scope === 'all';
  return {
    ...state,
    scope: expandToAll ? 'all' : state.scope,
    inboxMode: expandToAll ? 'all' : state.inboxMode,
    category: nextCategory,
    sort: nextCategory === 'meme_launchpad' || expandToAll ? 'first_observed' : state.sort,
  };
}

/** Rule 3: Selecting chain(s) from home opens all frontend items in that range; order-independent. */
export function applyV3ToggleChain(
  state: V3DiscoverFilterState,
  rawSlug: string,
): V3DiscoverFilterState {
  const slug = String(rawSlug || '').trim().toLowerCase();
  if (!slug || slug === 'all') {
    return { ...state, chains: [] };
  }
  const exists = state.chains.includes(slug);
  const nextChains = normSlugList(exists ? state.chains.filter((c) => c !== slug) : [...state.chains, slug]);
  if (nextChains.length === 0) {
    return { ...state, chains: [] };
  }
  const expandToAll = isFreshHomeDefault(state) || state.scope === 'all';
  return {
    ...state,
    scope: expandToAll ? 'all' : state.scope,
    inboxMode: expandToAll ? 'all' : state.inboxMode,
    chains: nextChains,
    sort: expandToAll || state.category === 'meme_launchpad' ? 'first_observed' : state.sort,
  };
}

/** Chain Radar dual-jump: chain projects or chain launchpads. */
export function applyV3ChainRadarJump(
  state: V3DiscoverFilterState,
  slug: string,
  target: 'projects' | 'launchpads',
): V3DiscoverFilterState {
  const clean = String(slug || '').trim().toLowerCase();
  return {
    ...state,
    scope: 'all',
    inboxMode: 'all',
    chains: clean ? [clean] : [],
    category: target === 'launchpads' ? 'meme_launchpad' : null,
    sort: 'first_observed',
  };
}

/** Rule 5: Clear all orthogonal filters while preserving current selected/all scope. */
export function applyV3ClearFilters(state: V3DiscoverFilterState): V3DiscoverFilterState {
  const keepScope = state.scope;
  return {
    ...createInitialV3DiscoverState(),
    scope: keepScope,
    inboxMode: keepScope === 'selected' ? 'pending' : 'all',
    sort: keepScope === 'selected' ? 'recommend' : 'first_observed',
  };
}

export function applyV3ToggleStage(state: V3DiscoverFilterState, stage: V3LaunchTimingStatus): V3DiscoverFilterState {
  return { ...state, stages: toggleItem(state.stages, stage) };
}
export function applyV3ToggleSignalSource(state: V3DiscoverFilterState, src: V3SignalSourceFilter): V3DiscoverFilterState {
  return { ...state, signalSources: toggleItem(state.signalSources, src) };
}
export function applyV3ToggleRating(state: V3DiscoverFilterState, rating: V3RatingFilter): V3DiscoverFilterState {
  return { ...state, ratings: toggleItem(state.ratings, rating) };
}
export function applyV3ToggleRisk(state: V3DiscoverFilterState, risk: V3RiskFilter): V3DiscoverFilterState {
  return { ...state, risks: toggleItem(state.risks, risk) };
}
export function applyV3ToggleSelectedOnly(state: V3DiscoverFilterState): V3DiscoverFilterState {
  return applyV3SelectScope(state, state.scope === 'selected' ? 'all' : 'selected');
}
export function applyV3TogglePublicAccess(state: V3DiscoverFilterState): V3DiscoverFilterState {
  const next = !state.publicAccessOnly;
  return { ...state, publicAccessOnly: next, includeUnknownAccess: next ? state.includeUnknownAccess : false };
}
export function applyV3ToggleIncludeUnknownAccess(state: V3DiscoverFilterState): V3DiscoverFilterState {
  return { ...state, publicAccessOnly: true, includeUnknownAccess: !state.includeUnknownAccess };
}

export interface V3ActiveFilterChip {
  id: string;
  kind:
    | 'category'
    | 'chain'
    | 'stage'
    | 'q'
    | 'publicAccess'
    | 'mechanism'
    | 'earlyMeme'
    | 'hasFunding'
    | 'signalSource'
    | 'rating'
    | 'risk'
    | 'firstObservedDays';
  value: string;
  label: string;
}

export function buildV3ActiveFilterChips(
  state: V3DiscoverFilterState,
  pick: (zh: string, en: string) => string = (zh) => zh,
  chainNameMap?: ReadonlyMap<string, string>,
): V3ActiveFilterChip[] {
  const chips: V3ActiveFilterChip[] = [];

  if (state.category) {
    const nav = V3_TOP_NAV_TABS.find((t) => t.id === state.category);
    const label = nav ? pick(nav.labelZh, nav.labelEn) : state.category;
    chips.push({ id: `cat:${state.category}`, kind: 'category', value: state.category, label });
  }
  for (const slug of state.chains) {
    const label = chainNameMap?.get(slug) || slug.toUpperCase();
    chips.push({ id: `chain:${slug}`, kind: 'chain', value: slug, label });
  }
  for (const stage of state.stages) {
    const opt = V3_STAGE_OPTIONS.find((o) => o.id === stage);
    chips.push({ id: `stage:${stage}`, kind: 'stage', value: stage, label: opt ? pick(opt.labelZh, opt.labelEn) : stage });
  }
  if (state.q.trim()) {
    chips.push({ id: 'q', kind: 'q', value: state.q.trim(), label: `“${state.q.trim()}”` });
  }
  if (state.publicAccessOnly) {
    chips.push({
      id: 'publicAccess',
      kind: 'publicAccess',
      value: state.includeUnknownAccess ? 'with_unknown' : 'strict',
      label: state.includeUnknownAccess ? pick('公开可参与（含未公布）', 'Public (+Unknown)') : pick('公开可参与', 'Public Access'),
    });
  }
  if (state.mechanism) {
    chips.push({ id: 'mechanism', kind: 'mechanism', value: '1', label: pick('机制盘', 'Mechanism') });
  }
  if (state.earlyMeme) {
    chips.push({ id: 'earlyMeme', kind: 'earlyMeme', value: '1', label: pick('早期 Meme', 'Early Meme') });
  }
  if (state.hasFunding) {
    chips.push({ id: 'hasFunding', kind: 'hasFunding', value: '1', label: pick('有融资背景', 'Funded') });
  }
  for (const src of state.signalSources) {
    const opt = V3_SIGNAL_SOURCE_OPTIONS.find((o) => o.id === src);
    chips.push({ id: `src:${src}`, kind: 'signalSource', value: src, label: opt ? pick(opt.labelZh, opt.labelEn) : src });
  }
  for (const r of state.ratings) {
    chips.push({ id: `rating:${r}`, kind: 'rating', value: r, label: pick(`${r} 级`, `Grade ${r}`) });
  }
  for (const rk of state.risks) {
    const opt = V3_RISK_OPTIONS.find((o) => o.id === rk);
    chips.push({ id: `risk:${rk}`, kind: 'risk', value: rk, label: opt ? pick(opt.labelZh, opt.labelEn) : rk });
  }
  if (state.firstObservedDays) {
    const opt = V3_OBSERVED_DAYS_OPTIONS.find((o) => o.days === state.firstObservedDays);
    chips.push({
      id: `days:${state.firstObservedDays}`,
      kind: 'firstObservedDays',
      value: String(state.firstObservedDays),
      label: opt ? pick(`首次发现 ${opt.labelZh}`, `Found ${opt.labelEn}`) : `${state.firstObservedDays}d`,
    });
  }
  return chips;
}

export function removeV3ActiveFilterChip(
  state: V3DiscoverFilterState,
  chip: Pick<V3ActiveFilterChip, 'kind' | 'value'>,
): V3DiscoverFilterState {
  switch (chip.kind) {
    case 'category':
      return { ...state, category: null };
    case 'chain':
      return { ...state, chains: state.chains.filter((c) => c !== chip.value) };
    case 'stage':
      return { ...state, stages: state.stages.filter((s) => s !== chip.value) };
    case 'q':
      return { ...state, q: '' };
    case 'publicAccess':
      return { ...state, publicAccessOnly: false, includeUnknownAccess: false };
    case 'mechanism':
      return { ...state, mechanism: false };
    case 'earlyMeme':
      return { ...state, earlyMeme: false };
    case 'hasFunding':
      return { ...state, hasFunding: false };
    case 'signalSource':
      return { ...state, signalSources: state.signalSources.filter((s) => s !== chip.value) };
    case 'rating':
      return { ...state, ratings: state.ratings.filter((r) => r !== chip.value) };
    case 'risk':
      return { ...state, risks: state.risks.filter((r) => r !== chip.value) };
    case 'firstObservedDays':
      return { ...state, firstObservedDays: null };
    default:
      return state;
  }
}

export function countV3MoreFilters(state: V3DiscoverFilterState): number {
  return (
    (state.mechanism ? 1 : 0) +
    (state.earlyMeme ? 1 : 0) +
    (state.hasFunding ? 1 : 0) +
    state.signalSources.length +
    state.ratings.length +
    state.risks.length +
    (state.firstObservedDays ? 1 : 0)
  );
}

export function toV3DiscoverQuery(state: V3DiscoverFilterState): DiscoverQuery {
  return {
    subtab: state.scope === 'selected' ? 'featured' : 'latest',
    pool: 'selected',
    v3Tab: state.scope,
    v3Category: state.category,
    v3Chains: state.chains,
    v3Stages: state.stages,
    v3Sort: state.sort,
    v3Mechanism: state.mechanism,
    v3EarlyMeme: state.earlyMeme,
    v3HasFunding: state.hasFunding,
    v3SignalSources: state.signalSources,
    v3Ratings: state.ratings,
    v3Risks: state.risks,
    v3FirstObservedDays: state.firstObservedDays,
    v3Access: state.publicAccessOnly ? 'public_open' : null,
    v3IncludeUnknown: state.publicAccessOnly && state.includeUnknownAccess ? true : undefined,
    inboxMode: state.inboxMode,
    q: state.q.trim() || undefined,
  };
}
