import { useCallback, useEffect, useState } from 'react';
import { Ban, Check, Copy, Gift, Plus, RefreshCw, Users } from 'lucide-react';
import {
  createAdminRedeemCodes,
  fetchAdminAffiliates,
  fetchAdminRedeemCodes,
  markAdminAffiliatePaid,
  revokeAdminRedeemCode,
} from '../lib/api-wave19';
import { copyTextSafe } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AdminAffiliateCommissionItem, AdminRedeemCodeItem } from '../types/api';

interface AdminGrowthBillingPanelProps {
  adminToken?: string;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function AdminGrowthBillingPanel({ adminToken, onToast }: AdminGrowthBillingPanelProps) {
  const { pick } = useI18n();
  const [codes, setCodes] = useState<AdminRedeemCodeItem[]>([]);
  const [affiliates, setAffiliates] = useState<AdminAffiliateCommissionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [durationDays, setDurationDays] = useState<number>(7);
  const [note, setNote] = useState('');
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cList, aList] = await Promise.all([
        fetchAdminRedeemCodes(adminToken).catch(() => []),
        fetchAdminAffiliates(adminToken).catch(() => []),
      ]);
      setCodes(cList);
      setAffiliates(aList);
    } finally {
      setLoading(false);
    }
  }, [adminToken]);

  useEffect(() => { void loadAll(); }, [loadAll]);

  const handleGenerate = async (override?: { days: number; noteText?: string }) => {
    const days = override?.days ?? durationDays;
    setBusyKey(`gen-${days}`);
    try {
      const created = await createAdminRedeemCodes(
        { plan_code: 'pro_personal', duration_days: days, count: 1, max_uses: 1, note: override?.noteText ?? note.trim() },
        adminToken
      );
      setNote('');
      const first = created[0]?.code || '';
      if (first) await copyTextSafe(first);
      onToast(
        first
          ? pick(`已生成 ${days} 天 Pro 兑换码并复制：${first}`, `Created & copied code: ${first}`)
          : pick(`已生成 ${created.length} 个兑换码`, `Created ${created.length} code(s)`),
        'success'
      );
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('生成兑换码失败', 'Failed to create code'), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevoke = async (code: string) => {
    setBusyKey(`rev-${code}`);
    try {
      await revokeAdminRedeemCode(code, adminToken);
      onToast(pick(`已作废兑换码 ${code}`, `Revoked ${code}`), 'info');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('作废失败', 'Revoke failed'), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleMarkPaid = async (id: string) => {
    setBusyKey(`pay-${id}`);
    try {
      await markAdminAffiliatePaid(id, 'Owner settled', adminToken);
      onToast(pick('已标记该笔 30% 分销佣金为已打款', 'Marked commission paid'), 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('标记失败', 'Mark paid failed'), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCopyCode = async (code: string) => {
    if (await copyTextSafe(code)) {
      setCopiedCode(code);
      onToast(pick(`已复制 ${code}`, `Copied ${code}`), 'success');
      window.setTimeout(() => setCopiedCode(null), 1500);
    }
  };

  return (
    <div data-testid="admin-growth-billing-panel" className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border-soft)] flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--ink)]">
            <Gift size={14} className="text-[var(--brand)]" />
            <span>{pick('Pro 兑换码管理', 'Pro Redeem Codes')} ({codes.length})</span>
          </div>
          <button type="button" onClick={() => void loadAll()} className="h-7 px-2.5 rounded border border-[var(--border)] bg-[var(--surface-sub)] text-2xs font-semibold text-[var(--ink-2)] inline-flex items-center gap-1">
            <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
            <span>{pick('刷新', 'Refresh')}</span>
          </button>
        </div>

        <div className="p-3.5 border-b border-[var(--border-soft)] bg-[var(--surface-sub)] space-y-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button type="button" disabled={busyKey !== null} data-testid="admin-quick-redeem-7d" onClick={() => void handleGenerate({ days: 7, noteText: '7天体验码' })} className="h-7 px-2.5 rounded border border-[var(--brand-border)] bg-[var(--brand-soft)] text-2xs font-semibold text-[var(--brand)]">
              {pick('一键生成 7天体验码', '1-Click 7d Trial')}
            </button>
            <button type="button" disabled={busyKey !== null} data-testid="admin-quick-redeem-30d" onClick={() => void handleGenerate({ days: 30, noteText: '30天Pro兑换码' })} className="h-7 px-2.5 rounded border border-[var(--green-border)] bg-[var(--green-soft)] text-2xs font-semibold text-[var(--green)]">
              {pick('一键生成 30天Pro兑换码', '1-Click 30d Pro')}
            </button>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <select value={durationDays} onChange={(e) => setDurationDays(Number(e.target.value))} className="h-8 rounded border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]">
              <option value={7}>7 天 (Pro)</option>
              <option value={14}>14 天 (Pro)</option>
              <option value={30}>30 天 (月付)</option>
              <option value={90}>90 天 (季付)</option>
              <option value={365}>365 天 (年付)</option>
            </select>
            <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder={pick('备注（可选）', 'Note')} className="flex-1 min-w-[100px] h-8 rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs text-[var(--ink)] focus:outline-none focus:border-[var(--brand)]" />
            <button type="button" disabled={busyKey !== null} data-testid="admin-create-redeem-btn" onClick={() => void handleGenerate()} className="h-8 px-3 rounded bg-[var(--brand)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50">
              <Plus size={12} />
              <span>{pick('生成兑换码', 'Create')}</span>
            </button>
          </div>
        </div>

        <div className="divide-y divide-[var(--border-soft)] max-h-[300px] overflow-y-auto">
          {codes.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--muted)]">{pick('暂无兑换码记录', 'No redeem codes yet')}</div>
          ) : codes.slice(0, 20).map((c) => (
            <div key={c.code} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-semibold mono-num text-[var(--ink)]">{c.code}</span>
                  <span className="rounded bg-[var(--surface-sub)] px-1.5 py-0 text-2xs mono-num text-[var(--ink-2)]">{c.duration_days}天 · {c.used_count}/{c.max_uses}</span>
                  <span className={`rounded px-1.5 py-0 text-2xs font-semibold ${c.status === 'active' ? 'bg-[var(--green-soft)] text-[var(--green)]' : 'bg-[var(--surface-sub)] text-[var(--muted)]'}`}>
                    {c.status === 'active' ? '有效' : c.status === 'exhausted' ? '已兑完' : '已作废'}
                  </span>
                </div>
                {c.note && <div className="text-2xs text-[var(--muted)] truncate mt-0.5">{c.note}</div>}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button type="button" onClick={() => void handleCopyCode(c.code)} className="h-7 px-2 rounded border border-[var(--border)] bg-[var(--surface)] text-2xs font-semibold text-[var(--ink-2)] inline-flex items-center gap-1">
                  {copiedCode === c.code ? <Check size={11} className="text-[var(--green)]" /> : <Copy size={11} />}
                  <span>复制</span>
                </button>
                {c.status === 'active' && (
                  <button type="button" disabled={busyKey === `rev-${c.code}`} onClick={() => void handleRevoke(c.code)} className="h-7 px-2 rounded border border-[var(--rose-border)] bg-[var(--rose-soft)] text-2xs font-semibold text-[var(--rose)] inline-flex items-center gap-1">
                    <Ban size={11} />
                    <span>作废</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border-soft)] inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--ink)]">
          <Users size={14} className="text-[var(--green)]" />
          <span>{pick('30% 分销佣金台账', '30% Affiliate Commissions')} ({affiliates.length})</span>
        </div>
        <div className="divide-y divide-[var(--border-soft)] max-h-[380px] overflow-y-auto">
          {affiliates.length === 0 ? (
            <div className="p-6 text-center text-xs text-[var(--muted)]">{pick('暂无分销返佣记录', 'No affiliate commissions yet')}</div>
          ) : affiliates.slice(0, 25).map((a) => (
            <div key={a.id} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-bold mono-num text-[var(--green)]">${a.commission_usd.toFixed(2)}</span>
                  <span className="text-2xs mono-num text-[var(--muted)]">(订单 ${a.order_amount_usd.toFixed(2)} × {Math.round(a.commission_rate * 100)}%)</span>
                  <span className={`rounded px-1.5 py-0 text-2xs font-semibold ${a.status === 'paid_out' ? 'bg-[var(--green-soft)] text-[var(--green)]' : 'bg-[var(--amber-soft)] text-[var(--amber-ink)]'}`}>
                    {a.status === 'paid_out' ? '已结算' : '待打款'}
                  </span>
                </div>
                <div className="text-2xs mono-num text-[var(--muted)] truncate">推荐人 {a.referrer_user_id} · 订单 {a.order_id}</div>
              </div>
              {a.status === 'accrued' && (
                <button type="button" disabled={busyKey === `pay-${a.id}`} data-testid={`admin-mark-affiliate-paid-${a.id}`} onClick={() => void handleMarkPaid(a.id)} className="h-7 px-2.5 rounded bg-[var(--green-soft)] border border-[var(--green-border)] text-2xs font-semibold text-[var(--green)] shrink-0">
                  标记已打款
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
