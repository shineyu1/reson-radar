import { useState } from 'react';
import { ChevronDown, ChevronUp, ExternalLink, ShieldCheck, Users } from 'lucide-react';
import { formatFollowers } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { ChainTgChannelItem, EcosystemPeople, EcosystemPersonItem } from '../../types/warroom-pulse';
import { Avatar } from '../Avatar';

interface WarRoomChainPeopleTabProps {
  people?: EcosystemPeople;
  tgChannels: ChainTgChannelItem[];
  onOpenProject?: (handle: string) => void;
}

function PeopleColumn({
  title, subtitle, dotCls, items, emptyText, onOpenProject,
}: {
  title: string; subtitle: string; dotCls: string; items: EcosystemPersonItem[];
  emptyText: string; onOpenProject?: (handle: string) => void;
}) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden flex flex-col">
      <div className="px-4 py-3 border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/45 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-2">
            <span className={`ar-dot ${dotCls}`} />
            <h3 className="ar-heading text-xs font-semibold text-[var(--ink)] m-0">{title}</h3>
          </div>
          <div className="text-[11px] text-[var(--muted)] mt-0.5">{subtitle}</div>
        </div>
        <span className="text-xs mono-num font-semibold text-[var(--ink-2)] shrink-0">{items.length}</span>
      </div>
      {items.length === 0 ? (
        <div className="p-5 text-center text-xs text-[var(--muted)]">{emptyText}</div>
      ) : (
        <div className="p-2.5 grid grid-cols-1 gap-1.5 max-h-[420px] overflow-y-auto">
          {items.map((acc) => (
            <div key={acc.handle} className="rounded-lg border border-[var(--border-soft)] bg-[var(--bg)]/60 hover:border-[var(--brand-border)] hover:bg-[var(--hover)] px-2.5 py-2 flex items-center justify-between gap-2 ar-ease">
              <a href={`https://x.com/${encodeURIComponent(acc.handle)}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 min-w-0 flex-1">
                <Avatar src={acc.avatar_url} handle={acc.handle} name={acc.display_name || acc.handle} size={26} rounded="full" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--ink)] truncate">{acc.display_name || `@${acc.handle}`}</div>
                  <div className="text-2xs text-[var(--muted)] mono-num truncate">@{acc.handle}</div>
                </div>
              </a>
              <div className="flex items-center gap-1.5 shrink-0">
                {acc.project_handle && onOpenProject && (
                  <button type="button" onClick={() => onOpenProject(acc.project_handle!)} className="h-6 px-2 rounded border border-[var(--border)] bg-[var(--surface)] text-[10px] font-medium text-[var(--ink-2)] hover:text-[var(--brand)] ar-ease">
                    {acc.project_handle}
                  </button>
                )}
                <a href={`https://x.com/${encodeURIComponent(acc.handle)}`} target="_blank" rel="noopener noreferrer" className="p-1 rounded text-[var(--muted)] hover:text-[var(--brand)] ar-ease" title={`https://x.com/${acc.handle}`}>
                  <ExternalLink size={11} />
                </a>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function WarRoomChainPeopleTab({ people, tgChannels, onOpenProject }: WarRoomChainPeopleTabProps) {
  const { pick } = useI18n();
  const [tgOpen, setTgOpen] = useState(false);

  const l1Items: EcosystemPersonItem[] = people?.l1_items?.length ? people.l1_items : (people?.l1 ?? []).map((h) => ({ handle: h, display_name: `@${h}`, avatar_url: '', role_label_zh: 'L1 官方核心' }));
  const l2Items: EcosystemPersonItem[] = people?.l2_items?.length ? people.l2_items : (people?.l2 ?? []).map((h) => ({ handle: h, display_name: `@${h}`, avatar_url: '', role_label_zh: 'L2 核心协议' }));
  const l3Items: EcosystemPersonItem[] = people?.l3_items?.length ? people.l3_items : (people?.l3 ?? []).map((h) => ({ handle: h, display_name: `@${h}`, avatar_url: '', role_label_zh: '生态建设者' }));
  const l3Count = people?.l3_count ?? 0;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        <PeopleColumn
          title={pick('L1 官方团队', 'L1 Official Team')}
          subtitle={pick('公链基金会、核心开发与官方 BD', 'Foundation, core devs & official BD')}
          dotCls="bg-[var(--brand)]" items={l1Items}
          emptyText={pick('暂未收录公开官方成员账号。', 'No official handles indexed yet.')}
        />
        <PeopleColumn
          title={pick('L2 核心协议方', 'L2 Core Protocols')}
          subtitle={pick('生态头部协议与原生应用官推', 'Flagship protocols & native app accounts')}
          dotCls="bg-[var(--green)]" items={l2Items}
          emptyText={pick('暂未收录核心协议方名单。', 'No core protocol accounts indexed yet.')}
          onOpenProject={onOpenProject}
        />
        <div className="space-y-2.5 flex flex-col">
          <PeopleColumn
            title={pick('L3 一线建设者与社区信号', 'L3 Builders & Community')}
            subtitle={pick('生态创始人及公开核心建设者', 'Ecosystem founders & public builders')}
            dotCls="bg-[var(--amber)]" items={l3Items}
            emptyText={l3Count > 0 ? pick(`已持续跟踪 ${l3Count} 位本链活跃社区与聪明钱信号源。`, `Tracking ${l3Count} active community & smart-money sources.`) : pick('暂未收录公开生态建设者账号。', 'No public builders indexed yet.')}
            onOpenProject={onOpenProject}
          />
          {l3Count > 0 && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 flex items-center gap-2 text-2xs text-[var(--ink-2)]">
              <ShieldCheck size={14} className="text-[var(--green)] shrink-0" />
              <span>{pick(`已接入 ${l3Count} 位本链活跃社区信号源参与实时异动发现（匿名保护）。`, `${l3Count} anonymized active community signal sources monitored.`)}</span>
            </div>
          )}
        </div>
      </div>

      {tgChannels.length > 0 && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <button type="button" onClick={() => setTgOpen((v) => !v)} className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-medium text-[var(--ink-2)] hover:bg-[var(--hover)] ar-ease">
            <span className="inline-flex items-center gap-2"><Users size={13} className="text-[var(--muted)]" /><span>{pick('相关 Telegram 公开频道', 'Public Telegram Channels')} ({tgChannels.length})</span></span>
            {tgOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {tgOpen && (
            <div className="px-4 pb-3.5 pt-2.5 border-t border-[var(--border-soft)] flex flex-wrap gap-2 text-xs">
              {tgChannels.map((ch) => (
                <a key={ch.channel_username} href={ch.url || '#'} target="_blank" rel="noopener noreferrer" className="rounded-md border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--brand-border)] hover:bg-[var(--hover)] px-2.5 py-1 inline-flex items-center gap-1.5 ar-ease">
                  <span className="font-medium text-[var(--ink)]">{ch.title}</span>
                  {ch.member_count !== null && <span className="text-2xs mono-num text-[var(--muted)]">{formatFollowers(ch.member_count)}</span>}
                  <ExternalLink size={10} className="text-[var(--muted)]" />
                </a>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
