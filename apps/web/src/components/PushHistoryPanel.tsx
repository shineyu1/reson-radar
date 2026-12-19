import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Bell, ChevronDown, ChevronUp, Clock, RefreshCw, ShieldAlert, XCircle } from 'lucide-react';
import type { DeliveryHistoryItem } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { Avatar } from './Avatar';
import { Badge, SegmentedControl, type BadgeTone } from './ui';

interface PushHistoryPanelProps {
  items: DeliveryHistoryItem[];
  loading: boolean;
  filter: string;
  highlightPushId?: number | null;
  onChangeFilter: (next: string) => void;
  onRefresh: () => void;
  onFocusProject: (handle: string) => void;
  /** Opens the 通知设置 drawer with the alert-rules section focused. */
  onOpenAlertRules: () => void;
}

const FILTER_TABS = [
  { id: 'all', zh: '全部', en: 'All' },
  { id: 'tracked_update', zh: '跟进进展', en: 'Tracked' },
  { id: 'milestone_alarm', zh: '截止提醒', en: 'Deadlines' },
  { id: 'featured_pick', zh: '项目精选', en: 'Featured' },
] as const;

function formatLocalTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function resolveDayBucket(iso: string, pick: (zh: string, en: string) => string): { key: string; label: string } {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return { key: 'earlier', label: pick('更早记录', 'Earlier') };
  const d = new Date(ms);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfTarget) / 86_400_000);
  if (diffDays <= 0) return { key: 'today', label: pick('今天', 'Today') };
  if (diffDays === 1) return { key: 'yesterday', label: pick('昨天', 'Yesterday') };
  const label = `${String(d.getMonth() + 1).padStart(2, '0')}月${String(d.getDate()).padStart(2, '0')}日`;
  return { key: `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`, label };
}

function eventMeta(eventType: string, pick: (zh: string, en: string) => string): {
  label: string; tone: BadgeTone; railCls: string; priority: 1 | 2 | 3;
} {
  if (eventType === 'security_circuit_breaker') {
    return { label: pick('安全预警', 'Security'), tone: 'danger', railCls: 'border-l-[var(--rose)]', priority: 1 };
  }
  if (eventType === 'mainnet_launch_alert') {
    return { label: pick('主网进展', 'Mainnet'), tone: 'success', railCls: 'border-l-[var(--green)]', priority: 1 };
  }
  if (eventType.startsWith('milestone_alarm')) {
    return { label: pick('截止提醒', 'Deadline'), tone: 'warning', railCls: 'border-l-[var(--amber)]', priority: 1 };
  }
  if (eventType === 'featured_pick') {
    return { label: pick('项目精选', 'Featured'), tone: 'success', railCls: 'border-l-[var(--green)]', priority: 2 };
  }
  return { label: pick('跟进进展', 'Tracked'), tone: 'brand', railCls: 'border-l-[var(--brand)]', priority: 2 };
}

function channelPlainName(type: DeliveryHistoryItem['channel_type'], pick: (zh: string, en: string) => string): string {
  if (type === 'web') return pick('网页', 'Web');
  if (type === 'feishu') return pick('飞书', 'Feishu');
  return 'TG';
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanPushField(raw: string, item: DeliveryHistoryItem): string {
  let s = String(raw || '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/^(?:[🚀⏰🔔🔥🟡⚡🟢⚠️🚨📌✨🎯💡📣📢]+\s*)+/gu, '')
    .replace(/^你追踪的\s*[^：:\n]+[：:]\s*/u, '')
    .replace(/^(?:解锁新阶段|进入新进展|关键节点调整|追踪变动|实时情报|项目进展|截止提醒)[：:]\s*/u, '')
    .replace(/\s*\([^()]{1,28}\s*·\s*[SABC]级\)\s*/gu, ' ')
    .replace(/\s*（[^（）]{1,28}\s*·\s*[SABC]级）\s*/gu, ' ')
    .trim();

  if (item.project_handle) {
    const eh = escapeRe(item.project_handle.replace(/^@+/, ''));
    s = s.replace(new RegExp(`\\s*\\(@?${eh}\\)`, 'gi'), '').replace(new RegExp(`^@${eh}\\s*[·｜|:：-]\\s*`, 'i'), '').trim();
  }
  if (item.project_name) {
    const en = escapeRe(item.project_name.trim());
    if (en) {
      s = s
        .replace(new RegExp(`\\s*[·｜|-]\\s*${en}\\s*(?:\\([^)]*\\)|（[^）]*）)?\\s*$`, 'i'), '')
        .replace(new RegExp(`^${en}\\s*(?:\\([^)]*\\)|（[^）]*）)?\\s*[·｜|:：-]\\s*`, 'i'), '')
        .trim();
    }
  }
  return s
    .replace(/^(?:[🚀⏰🔔🔥🟡⚡🟢⚠️🚨📌✨🎯💡]+\s*)+/gu, '')
    .replace(/^解锁新阶段[：:]\s*/u, '')
    .replace(/外部飞书\/电报通道当前已暂停，验证满意后可随时一键接通/g, '重要项目进展与截止时间将第一时间通知您')
    .trim();
}

function splitHeadlineAndDetail(title: string, summary: string, metaLabel: string, projName: string): { headline: string; detail: string } {
  const usableTitle = title && title !== metaLabel && title !== projName ? title : '';
  const titleLooksTruncated = Boolean(
    usableTitle && summary && summary.length > usableTitle.length + 6 && summary.startsWith(usableTitle.slice(0, Math.min(18, usableTitle.length)))
  );
  if (usableTitle && !titleLooksTruncated) {
    let cleanDetail = summary && summary !== usableTitle && !usableTitle.includes(summary.slice(0, 18)) ? summary : '';
    if (cleanDetail && cleanDetail.startsWith(usableTitle)) {
      cleanDetail = cleanDetail.slice(usableTitle.length).replace(/^[\s:：·\-—]+/, '').trim();
    }
    return { headline: usableTitle, detail: cleanDetail };
  }
  const body = summary || usableTitle;
  if (!body) return { headline: '', detail: '' };
  const firstLineBreak = body.indexOf('\n');
  if (firstLineBreak > 0 && firstLineBreak < 90) {
    return { headline: body.slice(0, firstLineBreak).trim(), detail: body.slice(firstLineBreak + 1).trim() };
  }
  const sentenceBreak = body.search(/[。！？!?;；]/);
  if (sentenceBreak > 8 && sentenceBreak < 72 && body.length > sentenceBreak + 8) {
    return { headline: body.slice(0, sentenceBreak + 1).trim(), detail: body.slice(sentenceBreak + 1).trim() };
  }
  return { headline: body, detail: '' };
}

export function PushHistoryPanel({
  items, loading, filter, highlightPushId, onChangeFilter, onRefresh, onFocusProject, onOpenAlertRules,
}: PushHistoryPanelProps) {
  const { pick } = useI18n();
  const [expandedMap, setExpandedMap] = useState<Record<number, boolean>>({});

  useEffect(() => {
    if (!highlightPushId) return;
    document.querySelector(`[data-testid="push-history-row-${highlightPushId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlightPushId, items.length]);

  const urgentCount = useMemo(
    () => items.filter((i) => i.event_type === 'security_circuit_breaker' || i.event_type.startsWith('milestone_alarm')).length,
    [items]
  );

  const groupedByDay = useMemo(() => {
    const groups: Array<{ key: string; label: string; rows: DeliveryHistoryItem[] }> = [];
    const indexMap = new Map<string, number>();
    for (const item of items) {
      const b = resolveDayBucket(item.sent_at || item.created_at, pick);
      const existingIdx = indexMap.get(b.key);
      if (existingIdx !== undefined) {
        groups[existingIdx]!.rows.push(item);
      } else {
        indexMap.set(b.key, groups.length);
        groups.push({ key: b.key, label: b.label, rows: [item] });
      }
    }
    return groups;
  }, [items, pick]);

  return (
    <section
      data-testid="push-history-panel"
      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] flex flex-col min-h-[520px] overflow-hidden"
    >
      {/* Header + Urgency Callout + Refresh */}
      <div className="px-4 py-3 border-b border-[var(--border-soft)] flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          {urgentCount > 0 && (
            <Badge tone="danger" dot>{pick(`${urgentCount} 条紧急/截止`, `${urgentCount} urgent`)}</Badge>
          )}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] inline-flex items-center gap-1.5 ar-ease disabled:opacity-55"
        >
          <RefreshCw size={11.5} className={loading ? 'animate-spin' : ''} />
          <span>{pick('刷新', 'Refresh')}</span>
        </button>
      </div>

      {/* Category Filter Strip */}
      <div className="px-4 py-2 border-b border-[var(--border-soft)] bg-[var(--bg)]/50 flex items-center overflow-x-auto no-scrollbar">
        <SegmentedControl
          size="sm"
          value={filter}
          onChange={onChangeFilter}
          options={FILTER_TABS.map((tab) => ({ id: tab.id, label: pick(tab.zh, tab.en), testId: `push-filter-${tab.id}` }))}
        />
      </div>

      {/* Date-Grouped Scannable Priority Feed */}
      <div className="flex-1 overflow-y-auto max-h-[760px]">
        {loading && items.length === 0 ? (
          <div className="p-10 text-center text-xs text-[var(--muted)]">{pick('正在加载通知…', 'Loading notifications…')}</div>
        ) : items.length === 0 ? (
          <div data-testid="push-empty-state" className="p-10 text-center space-y-1.5">
            <div className="text-[13.5px] font-semibold text-[var(--ink)]">
              {filter === 'featured_pick'
                ? pick('还没有精选项目提醒', 'No featured picks yet')
                : pick('收件箱很干净，暂无新提醒', 'All clear — no alerts yet')}
            </div>
            <div className="text-xs text-[var(--muted)] max-w-md mx-auto leading-relaxed">
              {pick(
                '仅接收你手动追踪项目的关键提醒：新阶段开启、截止前 1 小时提醒与官网安全预警；',
                'Only alerts for projects you track: new stages, 1-hour deadline alarms and security alerts. '
              )}
              <button
                type="button"
                data-testid="push-empty-open-rules"
                onClick={onOpenAlertRules}
                className="inline font-medium text-[var(--brand)] underline decoration-dotted underline-offset-2 hover:decoration-solid ar-ease"
              >
                {pick('开启「精选项目提醒」', 'Turn on featured project alerts')}
              </button>
              {pick(
                '后，另会收到少量新入选精选的 S/A 项目（默认关闭）。',
                ' to also get a few newly featured S/A projects (off by default).'
              )}
            </div>
          </div>
        ) : (
          groupedByDay.map((group) => (
            <div key={group.key}>
              <div className="sticky top-0 z-10 px-4 py-1.5 bg-[var(--surface-sub)]/95 backdrop-blur-sm border-y border-[var(--border-soft)] flex items-center justify-between text-[11.5px] font-semibold text-[var(--muted)]">
                <span>{group.label}</span>
                <span className="mono-num">{group.rows.length}</span>
              </div>

              <div className="divide-y divide-[var(--border-soft)]">
                {group.rows.map((item) => {
                  const meta = eventMeta(item.event_type, pick);
                  const chLabel = channelPlainName(item.channel_type, pick);
                  const isSent = item.status === 'sent';
                  const isFailed = item.status === 'failed';
                  const hasExtUrl = Boolean(item.action_url && /^https?:\/\//i.test(item.action_url) && !item.action_url.includes('127.0.0.1'));
                  const isSocial = /https?:\/\/(?:www\.)?(?:x\.com|twitter\.com|t\.me)\//i.test(item.action_url);
                  const cleanTitle = item.title ? cleanPushField(item.title, item) : '';
                  const cleanSummary = item.summary ? cleanPushField(item.summary, item) : '';
                  const { headline, detail } = splitHeadlineAndDetail(cleanTitle, cleanSummary, meta.label, item.project_name || '');
                  const isDigest = item.event_type === 'user_daily_digest';
                  const hasLongDetail = Boolean(detail && (detail.length > 90 || detail.includes('\n')));
                  const isExpanded = Boolean(expandedMap[item.id]);

                  return (
                    <div
                      key={item.id}
                      data-testid={`push-history-row-${item.id}`}
                      className={`border-l-[3px] px-4 py-3.5 hover:bg-[var(--hover)] ar-ease space-y-1.5 ${
                        highlightPushId === item.id
                          ? 'border-l-[var(--brand)] bg-[var(--selected)]'
                          : meta.priority === 1
                            ? `${meta.railCls} bg-[var(--surface)]`
                            : 'border-l-transparent'
                      }`}
                    >
                      {/* Level 0: Project avatar + notification body */}
                      <div className="flex items-start gap-2.5">
                        {item.project_handle || item.project_name ? (
                          <span
                            data-testid={`push-project-avatar-${item.id}`}
                            className="mt-0.5 inline-flex shrink-0"
                          >
                            <Avatar
                              src={item.project_avatar_url}
                              handle={item.project_handle}
                              name={item.project_name || item.project_handle}
                              size={32}
                              rounded="full"
                            />
                          </span>
                        ) : (
                          <span
                            data-testid={`push-project-avatar-${item.id}`}
                            className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-1 ring-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)]"
                            aria-hidden="true"
                          >
                            <Bell size={14} />
                          </span>
                        )}

                        <div className="min-w-0 flex-1 space-y-1.5">
                      {/* Level 1: Category Badge + Bold Project + Metadata + Timestamp */}
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 flex-wrap min-w-0">
                          <Badge tone={meta.tone} dot>{meta.label}</Badge>
                          {item.project_handle && (
                            <button
                              type="button"
                              onClick={() => onFocusProject(item.project_handle)}
                              className="text-[14px] font-semibold text-[var(--ink)] hover:text-[var(--brand)] ar-ease truncate max-w-[200px]"
                            >
                              {item.project_name || item.project_handle}
                            </button>
                          )}
                          {item.project_chain && (
                            <span className="text-[11.5px] text-[var(--muted)]">· {item.project_chain}</span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0 text-[11.5px] mono-num">
                          {!isSent && (
                            isFailed ? (
                              <span className="inline-flex items-center gap-1 font-medium text-[var(--rose)]" title={item.last_error || 'Failed'}>
                                <XCircle size={11.5} />
                                <span>{pick('失败', 'Failed')}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 font-medium text-[var(--amber-ink)]">
                                <Clock size={11.5} />
                                <span>{pick('发送中', 'Sending')}</span>
                              </span>
                            )
                          )}
                          <span className="rounded bg-[var(--surface-sub)] px-1.5 py-0.5 text-[10.5px] text-[var(--muted)]">
                            {chLabel}
                          </span>
                          <span className="text-[var(--muted)]">{formatLocalTime(item.sent_at || item.created_at)}</span>
                        </div>
                      </div>

                      {/* Level 2: Single Clear Scannable Takeaway Headline */}
                      {headline && (
                        <div className="text-[13.5px] font-medium text-[var(--ink)] leading-snug">
                          {headline}
                        </div>
                      )}

                      {/* Level 3: Quiet Collapsible Context + Inline Action Buttons */}
                      {detail && (
                        <div className="space-y-1">
                          <div className={`text-[12.5px] text-[var(--muted)] leading-relaxed whitespace-pre-line ${!isExpanded && !isDigest ? 'line-clamp-1' : !isExpanded && isDigest ? 'line-clamp-3' : ''}`}>
                            {detail}
                          </div>
                          {hasLongDetail && (
                            <button
                              type="button"
                              data-testid={`push-expand-btn-${item.id}`}
                              onClick={() => setExpandedMap((prev) => ({ ...prev, [item.id]: !isExpanded }))}
                              className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-[var(--brand)] hover:underline"
                            >
                              <span>{isExpanded ? pick('收起详情', 'Collapse') : pick('展开完整内容', 'Read more')}</span>
                              {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            </button>
                          )}
                        </div>
                      )}

                      {isFailed && item.last_error && (
                        <div className="rounded-lg border border-[var(--rose-border)] bg-[var(--rose-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--rose)] inline-flex items-center gap-1.5">
                          <ShieldAlert size={12} />
                          <span>{item.last_error}</span>
                        </div>
                      )}

                      {(item.project_handle || hasExtUrl) && (
                        <div className="flex items-center gap-2 pt-1 flex-wrap">
                          {item.project_handle && (
                            <button
                              type="button"
                              onClick={() => onFocusProject(item.project_handle)}
                              className="h-6 px-2.5 rounded-md bg-[var(--surface-sub)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand)] text-[11.5px] font-medium text-[var(--ink-2)] ar-ease"
                            >
                              {pick('查看项目详情 →', 'Open Project →')}
                            </button>
                          )}
                          {hasExtUrl && (
                            <a
                              href={item.action_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="h-6 px-2.5 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11.5px] font-medium text-[var(--muted)] inline-flex items-center gap-1 ar-ease"
                            >
                              <span>{isSocial ? pick('原推文', 'Tweet') : pick('去参与', 'Join')}</span>
                              <ArrowUpRight size={11} />
                            </a>
                          )}
                        </div>
                      )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
