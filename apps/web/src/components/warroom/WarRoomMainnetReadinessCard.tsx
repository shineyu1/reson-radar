import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  BellRing,
  Check,
  ChevronDown,
  ChevronUp,
  Circle,
  Droplets,
  Loader2,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { copyTextSafe, formatRelativeTime, safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { ChainMainnetReadiness, ReadinessLevel } from '../../types/mainnet-readiness';

interface WarRoomMainnetReadinessCardProps {
  readiness: ChainMainnetReadiness;
  subscribed: boolean;
  onToggleSubscribe: (nextSubscribed: boolean) => Promise<void>;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

function levelBadgeStyle(level: ReadinessLevel): { pill: string; bar: string; dot: string } {
  if (level === 'live') {
    return {
      pill: 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]',
      bar: 'bg-[var(--green)]',
      dot: 'bg-[var(--green)]',
    };
  }
  if (level === 'imminent') {
    return {
      pill: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]',
      bar: 'bg-[var(--brand)]',
      dot: 'bg-[var(--amber)]',
    };
  }
  if (level === 'warming') {
    return {
      pill: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]',
      bar: 'bg-[var(--brand)]',
      dot: 'bg-[var(--brand)]',
    };
  }
  return {
    pill: 'bg-[var(--surface-sub)] text-[var(--ink-2)] border-[var(--border)]',
    bar: 'bg-[var(--ink-2)]',
    dot: 'bg-[var(--muted)]',
  };
}

export function WarRoomMainnetReadinessCard({
  readiness,
  subscribed,
  onToggleSubscribe,
  onToast,
}: WarRoomMainnetReadinessCardProps) {
  const { lang, pick, bilingual } = useI18n();
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [addingWallet, setAddingWallet] = useState(false);

  useEffect(() => {
    setEvidenceOpen(false);
  }, [readiness.slug]);

  const tone = levelBadgeStyle(readiness.level);
  const isLive = readiness.completed_steps >= 5;
  const badgeText = bilingual(readiness.badge_zh, readiness.badge_en);
  const verdict = bilingual(readiness.verdict_zh, readiness.verdict_en);
  const caution = bilingual(readiness.caution_zh, readiness.caution_en);
  const tips = lang === 'en' ? readiness.action_tips_en : readiness.action_tips_zh;
  const faucetHref = !isLive ? safeExternalUrl(readiness.faucet_url) : null;
  const bridgeHref = isLive ? safeExternalUrl(readiness.bridge_url) : null;

  const handleToggleAlert = async () => {
    if (toggling) return;
    setToggling(true);
    try {
      await onToggleSubscribe(!subscribed);
    } finally {
      setToggling(false);
    }
  };

  const handleAddNetwork = async () => {
    if (!readiness.public_rpc_url || addingWallet) return;
    const eth = (window as unknown as { ethereum?: { request?: (args: { method: string; params?: unknown[] }) => Promise<unknown> } }).ethereum;
    if (!eth?.request || !readiness.mainnet_chain_id) {
      await copyTextSafe(readiness.public_rpc_url);
      onToast(
        pick(
          `已复制 ${readiness.name} 主网 RPC${readiness.mainnet_chain_id ? `（ChainID ${readiness.mainnet_chain_id}）` : ''}`,
          `Copied ${readiness.name} mainnet RPC`,
        ),
        'success',
      );
      return;
    }
    setAddingWallet(true);
    try {
      await eth.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: `0x${readiness.mainnet_chain_id.toString(16)}`,
            chainName: readiness.name,
            nativeCurrency: { name: readiness.native_gas || 'ETH', symbol: readiness.native_gas || 'ETH', decimals: 18 },
            rpcUrls: [readiness.public_rpc_url],
            ...(readiness.explorer_url ? { blockExplorerUrls: [readiness.explorer_url] } : {}),
          },
        ],
      });
      onToast(pick(`已请求将 ${readiness.name} 添加到钱包`, `Requested adding ${readiness.name} to wallet`), 'success');
    } catch {
      await copyTextSafe(readiness.public_rpc_url);
      onToast(pick('未能唤起钱包，已为你复制主网 RPC 地址', 'Copied mainnet RPC URL to clipboard'), 'info');
    } finally {
      setAddingWallet(false);
    }
  };

  return (
    <section
      data-testid="warroom-mainnet-readiness-card"
      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden"
    >
      {/* Header Row: Plain Status + 1-Click Subscribe / Add Wallet */}
      <div className="px-3.5 sm:px-5 py-3.5 border-b border-[var(--border-soft)] flex items-start sm:items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="ar-heading text-sm font-semibold text-[var(--ink)] m-0">
              {pick('主网上线进度', 'Mainnet Launch Progress')}
            </h2>
            <span
              data-testid="readiness-status-badge"
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-semibold mono-num ${tone.pill}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} />
              <span>{badgeText}</span>
              <span className="opacity-75">· {readiness.completed_steps}/{readiness.total_steps}</span>
            </span>
          </div>
          <div className="text-[11.5px] text-[var(--muted)] flex items-center gap-1.5 flex-wrap">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--green)]" />
            <span>{pick('Reson 自动盯盘中', 'Reson auto-monitoring')}</span>
            {readiness.last_checked_at && (
              <>
                <span className="text-[var(--muted-2)]">·</span>
                <span className="mono-num">
                  {pick('最近核验 ', 'Checked ')}{formatRelativeTime(readiness.last_checked_at, lang)}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {faucetHref && (
            <a
              href={faucetHref}
              target="_blank"
              rel="noopener noreferrer"
              className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1.5 ar-ease"
            >
              <Droplets size={12.5} />
              <span>{pick('测试网领水', 'Faucet')}</span>
              <ArrowUpRight size={11} className="opacity-60" />
            </a>
          )}
          {bridgeHref && (
            <a
              href={bridgeHref}
              target="_blank"
              rel="noopener noreferrer"
              className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1.5 ar-ease"
            >
              <span>{pick('前往官桥', 'Official Bridge')}</span>
              <ArrowUpRight size={11} className="opacity-60" />
            </a>
          )}
          {isLive && readiness.public_rpc_url ? (
            <button
              type="button"
              data-testid="readiness-add-wallet-btn"
              disabled={addingWallet}
              onClick={() => void handleAddNetwork()}
              className="h-8 px-3 rounded-lg bg-[var(--green)] text-white hover:opacity-90 text-xs font-semibold inline-flex items-center gap-1.5 ar-ease disabled:opacity-60"
            >
              {addingWallet ? <Loader2 size={12.5} className="animate-spin" /> : <Wallet size={12.5} />}
              <span>{pick('一键添加网络', 'Add Network')}</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="readiness-subscribe-btn"
              disabled={toggling}
              onClick={() => void handleToggleAlert()}
              className={`h-8 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 ar-ease disabled:opacity-60 ${
                subscribed
                  ? 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)] hover:opacity-90'
                  : 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] hover:opacity-90'
              }`}
            >
              {toggling ? (
                <Loader2 size={12.5} className="animate-spin" />
              ) : subscribed ? (
                <BellRing size={12.5} />
              ) : (
                <Bell size={12.5} />
              )}
              <span>{subscribed ? pick('已开启开闸提醒', 'Launch Alert On') : pick('开闸通知我', 'Notify on Launch')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Body: 5-Step Friendly Stepper + Verdict + Caution + Actionable Tips */}
      <div className="px-3.5 sm:px-5 py-4 space-y-3.5">
        {/* 5-Segment Bar + Stepper Labels */}
        <div className="space-y-2.5">
          <div className="grid grid-cols-5 gap-1.5" aria-hidden="true">
            {readiness.steps.map((s) => (
              <div
                key={s.key}
                className={`h-1.5 rounded-full transition-colors ${
                  s.state === 'done'
                    ? tone.bar
                    : s.state === 'active'
                      ? 'bg-[var(--brand-soft)] ring-1 ring-[var(--brand-border)]'
                      : 'bg-[var(--surface-sub)]'
                }`}
              />
            ))}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {readiness.steps.map((s) => {
              const title = bilingual(s.title_zh, s.title_en);
              const summary = bilingual(s.summary_zh, s.summary_en);
              const done = s.state === 'done';
              const active = s.state === 'active';
              return (
                <div
                  key={s.key}
                  title={summary}
                  className={`rounded-lg px-2.5 py-2 border transition-colors ${
                    done
                      ? 'border-[var(--border-soft)] bg-[var(--surface-sub)]/45'
                      : active
                        ? 'border-[var(--brand-border)]/70 bg-[var(--brand-soft)]/35'
                        : 'border-transparent bg-[var(--surface-sub)]/20 opacity-70'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {done ? (
                      <span className={`h-4 w-4 rounded-full ${isLive ? 'bg-[var(--green-soft)] text-[var(--green)]' : 'bg-[var(--brand-soft)] text-[var(--brand)]'} inline-flex items-center justify-center shrink-0`}>
                        <Check size={10} strokeWidth={2.6} />
                      </span>
                    ) : active ? (
                      <span className="h-4 w-4 rounded-full bg-[var(--amber-soft)] text-[var(--amber-ink)] inline-flex items-center justify-center shrink-0">
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--amber)]" />
                      </span>
                    ) : (
                      <Circle size={12} className="text-[var(--muted-2)] shrink-0" />
                    )}
                    <span className={`text-xs truncate ${done || active ? 'font-semibold text-[var(--ink)]' : 'font-medium text-[var(--muted)]'}`}>
                      {title}
                    </span>
                  </div>
                  <p className="m-0 mt-1 text-[11px] text-[var(--muted)] leading-snug line-clamp-2">{summary}</p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Verdict + Caution + What You Can Do Now */}
        <div className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/35 p-3.5 space-y-2.5">
          <p className="m-0 text-[13px] font-medium text-[var(--ink)] leading-relaxed">{verdict}</p>

          {caution && (
            <div
              data-testid="readiness-caution-box"
              className="rounded-lg border border-[var(--amber-border)] bg-[var(--amber-soft)] px-3 py-2 flex items-start gap-2 text-xs text-[var(--amber-ink)] leading-relaxed"
            >
              <AlertTriangle size={14} className="shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold mr-1">{pick('资金避坑提示：', 'Safety Note: ')}</span>
                <span>{caution}</span>
              </div>
            </div>
          )}

          {tips.length > 0 && (
            <div className="pt-0.5 space-y-1">
              <div className="text-[11px] font-semibold text-[var(--muted)]">
                {pick('现在建议做什么', 'What You Can Do Right Now')}
              </div>
              <ul className="m-0 pl-4 space-y-1 text-xs text-[var(--ink-2)] leading-relaxed list-disc">
                {tips.map((tip, i) => (
                  <li key={i}>{tip}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Recent Plain-Language Progress Updates */}
        {readiness.recent_updates.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-[var(--muted)]">
              {pick('近期关键动静', 'Recent Milestones')}
            </div>
            <div className="divide-y divide-[var(--border-soft)] rounded-lg border border-[var(--border-soft)] bg-[var(--surface)] overflow-hidden">
              {readiness.recent_updates.map((u) => {
                const headline = bilingual(u.headline_zh, u.headline_en);
                return (
                  <div key={u.id} className="px-3 py-2 flex items-start sm:items-center justify-between gap-2.5 flex-wrap text-xs">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <span className={`h-1.5 w-1.5 rounded-full mt-1.5 shrink-0 ${u.step >= 4 ? 'bg-[var(--green)]' : 'bg-[var(--brand)]'}`} />
                      <span className="text-[var(--ink-2)] leading-snug">{headline}</span>
                    </div>
                    <span className="text-[11px] text-[var(--muted-2)] mono-num shrink-0">
                      {formatRelativeTime(u.occurred_at, lang)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Collapsible Proof / Evidence Drawer (collapsed by default so zero geek clutter) */}
        {readiness.evidence_items.length > 0 && (
          <div className="pt-0.5">
            <button
              type="button"
              data-testid="readiness-evidence-toggle"
              onClick={() => setEvidenceOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--ink)] ar-ease"
            >
              <ShieldCheck size={12.5} className="text-[var(--brand)]" />
              <span>
                {pick(
                  `查看监控依据（已核验 ${readiness.evidence_items.length} 项公开来源）`,
                  `View Verification Sources (${readiness.evidence_items.length} checked)`,
                )}
              </span>
              {evidenceOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>

            {evidenceOpen && (
              <div
                data-testid="readiness-evidence-list"
                className="mt-2 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)]/35 divide-y divide-[var(--border-soft)]"
              >
                {readiness.evidence_items.map((ev, idx) => {
                  const href = safeExternalUrl(ev.url);
                  const lbl = bilingual(ev.label_zh, ev.label_en);
                  return (
                    <div key={`${ev.url}-${idx}`} className="px-3 py-2 flex items-center justify-between gap-3 text-[11.5px]">
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--ink)] truncate">{lbl}</div>
                        <div className="text-[11px] text-[var(--muted)] truncate mono-num">{ev.detail}</div>
                      </div>
                      {href && (
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 text-[11px] font-medium text-[var(--brand)] hover:underline inline-flex items-center gap-0.5"
                        >
                          <span>{pick('核验', 'Verify')}</span>
                          <ArrowUpRight size={11} />
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
