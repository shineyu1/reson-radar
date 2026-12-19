import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, RefreshCw, Search, Sparkles } from 'lucide-react';
import {
  CIRCLE_LABELS,
  PLAY_TAG_LABELS,
  ROLE_AXIS_LABELS,
  batchAddAdminSmartAccounts,
  fetchAdminSmartAccounts,
  labelOf,
  patchAdminSmartAccount,
  type AdminSmartAccountPatchPayload,
  type AdminSmartAccountsListResponse,
} from '../lib/admin-smart-accounts-api';
import {
  filterSmartAccountsByQuickTab,
  resolveRadarSummary,
  type SmartAccountQuickTab,
} from '../lib/admin-smart-radar-helpers';
import { useI18n } from '../lib/i18n';
import { normalizeUserSearchQuery } from '../lib/search-query';
import { AdminSmartAccountRow } from './AdminSmartAccountRow';
import { AdminSmartRadarSummaryCards } from './AdminSmartRadarSummaryCards';

interface AdminSmartAccountsPanelProps {
  adminToken?: string;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

const PAGE_SIZE = 40;

export function AdminSmartAccountsPanel({ adminToken, onToast }: AdminSmartAccountsPanelProps) {
  const { lang, pick } = useI18n();
  const [data, setData] = useState<AdminSmartAccountsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyHandle, setBusyHandle] = useState<string | null>(null);

  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('all');
  const [roleAxis, setRoleAxis] = useState('all');
  const [chain, setChain] = useState('all');
  const [playTag, setPlayTag] = useState('all');
  const [circle, setCircle] = useState('all');
  const [quickTab, setQuickTab] = useState<SmartAccountQuickTab>('all');
  const [sort, setSort] = useState('power');
  const [offset, setOffset] = useState(0);

  const [batchText, setBatchText] = useState('');
  const [batchStatus, setBatchStatus] = useState<'active' | 'probation'>('active');
  const [batchRole, setBatchRole] = useState('');
  const [batchCircle, setBatchCircle] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const serverRadarTier =
        quickTab === 'active_radar' ? 'active_radar' : quickTab === 'vault_only' ? 'vault_only' : undefined;
      const serverHygieneTier = quickTab === 'sniper' ? 'sniper' : undefined;
      const res = await fetchAdminSmartAccounts(
        {
          q, status, role_axis: roleAxis, chain, play_tag: playTag, social_circle: circle,
          radar_tier: serverRadarTier, hygiene_tier: serverHygieneTier,
          sort, limit: PAGE_SIZE, offset,
        },
        adminToken,
      );
      setData(res);
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('加载聪明钱信源失败', 'Failed to load smart sources'), 'error');
    } finally {
      setLoading(false);
    }
  }, [q, status, roleAxis, chain, playTag, circle, quickTab, sort, offset, adminToken, onToast, pick]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const handleBatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!batchText.trim() || batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await batchAddAdminSmartAccounts(
        {
          raw_text: batchText.replace(/＠/g, '@').replace(/[\u200B-\u200F\uFEFF]/g, ''),
          status: batchStatus,
          role_axis: batchRole || undefined,
          social_circle: batchCircle || undefined,
        },
        adminToken,
      );
      setBatchText('');
      onToast(
        pick(
          `已导入 ${res.created_count} 个新信源、更新 ${res.updated_count} 个${res.skipped_count ? `（跳过 ${res.skipped_count} 个）` : ''}`,
          `Added ${res.created_count}, updated ${res.updated_count}${res.skipped_count ? ` (${res.skipped_count} skipped)` : ''}`,
        ),
        'success',
      );
      setOffset(0);
      void loadList();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('导入失败', 'Import failed'), 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  const handlePatch = async (handle: string, payload: AdminSmartAccountPatchPayload) => {
    setBusyHandle(handle);
    try {
      await patchAdminSmartAccount(handle, payload, adminToken);
      onToast(pick(`已更新 @${handle}`, `Updated @${handle}`), 'success');
      void loadList();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('更新失败', 'Update failed'), 'error');
    } finally {
      setBusyHandle(null);
    }
  };

  const kpis = data?.kpis ?? { active_count: 0, probation_auto_count: 0, elite_75_count: 0, never_scanned_count: 0 };
  const radarSummary = useMemo(() => resolveRadarSummary(data), [data]);
  const facets = data?.facets;
  const total = data?.total ?? 0;
  const items = data?.items ?? [];
  const visibleItems = useMemo(() => filterSmartAccountsByQuickTab(items, quickTab), [items, quickTab]);

  return (
    <div data-testid="admin-smart-accounts-panel" className="space-y-4">
      {/* Top Dual View Overview: Active Radar vs Static Vault + Quick Filter Tabs */}
      <AdminSmartRadarSummaryCards
        summary={radarSummary}
        kpis={kpis}
        quickTab={quickTab}
        onChangeQuickTab={(nextTab) => {
          setQuickTab(nextTab);
          setOffset(0);
        }}
      />

      {/* 1-Click Batch Import Bar */}
      <form
        onSubmit={(e) => void handleBatchSubmit(e)}
        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
            <Sparkles size={14} className="text-[var(--brand)]" />
            <span>{pick('极简一键加猎手（Agent 自动补全 5 轴标签）', '1-Click Batch Add Scouts (Auto 5-Axis Tagging)')}</span>
          </div>
          <span className="text-2xs text-[var(--muted)]">
            {pick('仅需贴 @handle 或 x.com 链接，无需手动填表', 'Paste @handles or x.com URLs — no manual form required')}
          </span>
        </div>

        <div className="flex flex-col md:flex-row gap-2">
          <input
            type="text"
            data-testid="smart-accounts-batch-input"
            value={batchText}
            onChange={(e) => setBatchText(e.target.value)}
            placeholder={pick('粘贴 1 个或多个 @handle / X 链接，Agent 自动识别圈层与打法并入库试训…', 'Paste 1+ @handles or x.com URLs (space/comma separated)…')}
            className="flex-1 h-8 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-xs text-[var(--ink)] focus:outline-none focus:border-[var(--brand)]"
          />
          <select
            value={batchStatus}
            onChange={(e) => setBatchStatus(e.target.value as 'active' | 'probation')}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]"
          >
            <option value="active">{pick('直接启用', 'Active')}</option>
            <option value="probation">{pick('入库试训', 'Probation')}</option>
          </select>
          <select
            value={batchRole}
            onChange={(e) => setBatchRole(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]"
          >
            <option value="">{pick('身份：自动识别', 'Role: Auto')}</option>
            {Object.keys(ROLE_AXIS_LABELS).map((r) => (
              <option key={r} value={r}>{labelOf(ROLE_AXIS_LABELS, r, lang)}</option>
            ))}
          </select>
          <select
            value={batchCircle}
            onChange={(e) => setBatchCircle(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]"
          >
            <option value="">{pick('圈层：自动识别', 'Circle: Auto')}</option>
            {Object.keys(CIRCLE_LABELS).map((c) => (
              <option key={c} value={c}>{labelOf(CIRCLE_LABELS, c, lang)}</option>
            ))}
          </select>
          <button
            type="submit"
            disabled={batchBusy || !batchText.trim()}
            data-testid="smart-accounts-batch-submit"
            className="h-8 px-3.5 rounded-lg bg-[var(--brand)] text-white text-xs font-bold inline-flex items-center justify-center gap-1 disabled:opacity-50"
          >
            <Plus size={13} />
            <span>{batchBusy ? pick('导入中…', 'Adding…') : pick('一键导入', 'Add')}</span>
          </button>
        </div>
      </form>

      {/* Filter Bar + Glass-Box Roster */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="border-b border-[var(--border)] bg-[var(--surface-sub)]/40 px-3.5 py-2.5 flex items-center gap-2 flex-wrap">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setOffset(0);
              const parsed = normalizeUserSearchQuery(qInput);
              setQ(parsed.explicitHandle ? parsed.extractedHandle : parsed.normalizedQuery || parsed.rawTrimmed);
            }}
            className="flex-1 min-w-[180px] flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 h-7"
          >
            <Search size={12} className="text-[var(--muted)] shrink-0" />
            <input
              type="text"
              value={qInput}
              onChange={(e) => { setQInput(e.target.value); if (!e.target.value.trim()) { setOffset(0); setQ(''); } }}
              placeholder={pick('搜索 @handle / 简介 / 圈层 回车…', 'Search @handle / bio / circle…')}
              className="flex-1 min-w-0 bg-transparent text-xs text-[var(--ink)] focus:outline-none"
            />
          </form>

          <select value={status} onChange={(e) => { setOffset(0); setStatus(e.target.value); }} className="h-7 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]">
            <option value="all">{pick('全部状态', 'All Status')}</option>
            <option value="active">{pick('正式启用', 'Active')}</option>
            <option value="probation">{pick('试训中', 'Probation')}</option>
            <option value="paused">{pick('已暂停', 'Paused')}</option>
            <option value="rejected">{pick('已剔除', 'Rejected')}</option>
          </select>

          <select value={roleAxis} onChange={(e) => { setOffset(0); setRoleAxis(e.target.value); }} className="h-7 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]">
            <option value="all">{pick('全部身份', 'All Roles')}</option>
            {(facets?.role_axes ?? []).map((f) => (
              <option key={f.value} value={f.value}>{labelOf(ROLE_AXIS_LABELS, f.value, lang)} ({f.count})</option>
            ))}
          </select>

          <select value={circle} onChange={(e) => { setOffset(0); setCircle(e.target.value); }} className="h-7 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]">
            <option value="all">{pick('全部圈层', 'All Circles')}</option>
            {(facets?.social_circles ?? []).map((f) => (
              <option key={f.value} value={f.value}>{labelOf(CIRCLE_LABELS, f.value, lang)} ({f.count})</option>
            ))}
          </select>

          <select value={chain} onChange={(e) => { setOffset(0); setChain(e.target.value); }} className="h-7 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]">
            <option value="all">{pick('全部公链', 'All Chains')}</option>
            {(facets?.chains ?? []).map((f) => (
              <option key={f.value} value={f.value}>#{f.value} ({f.count})</option>
            ))}
          </select>

          <select value={playTag} onChange={(e) => { setOffset(0); setPlayTag(e.target.value); }} className="h-7 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]">
            <option value="all">{pick('全部打法', 'All Plays')}</option>
            {(facets?.play_tags ?? []).map((f) => (
              <option key={f.value} value={f.value}>{labelOf(PLAY_TAG_LABELS, f.value, lang)} ({f.count})</option>
            ))}
          </select>

          <select value={sort} onChange={(e) => { setOffset(0); setSort(e.target.value); }} className="h-7 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]">
            <option value="power">{pick('按实力分', 'By Power')}</option>
            <option value="hits">{pick('按命中数', 'By Hits')}</option>
            <option value="noise">{pick('按噪音率', 'By Noise')}</option>
            <option value="recent">{pick('按更新时间', 'Recently Updated')}</option>
          </select>

          <button
            type="button"
            onClick={() => void loadList()}
            className="h-7 w-7 rounded-md border border-[var(--border)] bg-[var(--surface)] inline-flex items-center justify-center text-[var(--ink-2)]"
            title={pick('刷新', 'Refresh')}
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        {loading && !data ? (
          <div className="p-8 text-center text-xs text-[var(--muted)]">{pick('正在加载聪明钱信源库…', 'Loading smart sources…')}</div>
        ) : visibleItems.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--muted)]">{pick('当前筛选条件下暂无信源', 'No smart sources match filters')}</div>
        ) : (
          <div>
            {visibleItems.map((item) => (
              <AdminSmartAccountRow
                key={item.handle}
                item={item}
                busy={busyHandle === item.handle}
                onPatch={handlePatch}
              />
            ))}
          </div>
        )}

        <div className="px-3.5 py-2 border-t border-[var(--border-soft)] bg-[var(--surface-sub)]/30 flex items-center justify-between text-2xs text-[var(--muted)]">
          <span className="mono-num">
            {pick(`共 ${total} 个信源，当前第 ${total === 0 ? 0 : offset + 1}–${Math.min(total, offset + items.length)} 条`, `Showing ${total === 0 ? 0 : offset + 1}–${Math.min(total, offset + items.length)} of ${total}`)}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={offset === 0 || loading}
              onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
              className="h-6 px-2 rounded border border-[var(--border)] bg-[var(--surface)] inline-flex items-center gap-0.5 disabled:opacity-40"
            >
              <ChevronLeft size={12} />
              <span>{pick('上一页', 'Prev')}</span>
            </button>
            <button
              type="button"
              disabled={offset + PAGE_SIZE >= total || loading}
              onClick={() => setOffset((o) => o + PAGE_SIZE)}
              className="h-6 px-2 rounded border border-[var(--border)] bg-[var(--surface)] inline-flex items-center gap-0.5 disabled:opacity-40"
            >
              <span>{pick('下一页', 'Next')}</span>
              <ChevronRight size={12} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
