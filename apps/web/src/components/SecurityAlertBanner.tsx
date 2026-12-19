import { AlertTriangle, ExternalLink, Globe, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { extractRootDomain, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { DomainVerification, SecurityAlert } from '../types/api';

interface SecurityAlertBannerProps {
  alert?: SecurityAlert | null;
  domainVerification?: DomainVerification | null;
}

export function SecurityAlertBanner({ alert, domainVerification }: SecurityAlertBannerProps) {
  const { lang, pick, t } = useI18n();

  const isDomainHijack = domainVerification?.status === 'changed_alert';
  const showCritical = Boolean((alert?.active && alert.level === 'critical') || isDomainHijack);
  const showWarning = !showCritical && Boolean(alert?.active && alert.level === 'warning');

  if (!showCritical && !showWarning) return null;

  const headline =
    (lang === 'en' ? alert?.headline_en : alert?.headline_zh) ||
    (isDomainHijack
      ? pick(
          `监测到官方根域名突变（${domainVerification?.previous_root_domain || '原域名'} → ${domainVerification?.canonical_root_domain || '新域名'}），疑似劫持或钓鱼换链！`,
          `Canonical root domain changed (${domainVerification?.previous_root_domain || 'prev'} → ${domainVerification?.canonical_root_domain || 'new'}) — potential hijack!`
        )
      : pick(
          '监测到疑似账号被盗或高危钓鱼风险，请切勿连接主钱包或签名授权！',
          'Suspected account compromise or phishing risk detected. Do NOT sign transactions!'
        ));

  const evidenceHref = safeExternalUrl(alert?.evidence_url || undefined);

  if (showCritical) {
    return (
      <div
        data-testid="security-alert-banner-critical"
        className="shrink-0 bg-[#DC2626] text-white px-4 py-2.5 border-b border-red-800"
      >
        <div className="flex items-start gap-2.5">
          <ShieldAlert size={16} className="mt-0.5 shrink-0 text-red-100" />
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-extrabold uppercase tracking-wider text-red-100">
                {t('sec.criticalTitle')}
                {alert?.reply_locked ? pick(' · 评论区已锁', ' · Replies Locked') : ''}
              </span>
              {evidenceHref && (
                <a
                  href={evidenceHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-semibold underline text-white/95 hover:text-white inline-flex items-center gap-0.5"
                >
                  <span>{pick('查看只读证据', 'Read-only evidence')}</span>
                  <ExternalLink size={10} />
                </a>
              )}
            </div>
            <p className="mt-0.5 text-sm font-semibold text-white m-0">{headline}</p>
            <div className="mt-1 text-xs text-red-100">
              {pick(
                '安全熔断已激活：系统已拦截高危外链，请等待官方多渠道澄清后再交互。',
                'Safety fuse active: risky external links are blocked until official clarification.'
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="security-alert-banner-warning"
      className="shrink-0 bg-[var(--amber-soft)] border-b border-[var(--amber-border)] px-4 py-2 text-xs text-[var(--amber-ink)] flex items-start gap-2"
    >
      <AlertTriangle size={14} className="mt-0.5 shrink-0" />
      <div className="flex-1 min-w-0">
        <span className="font-bold mr-1.5">{t('sec.warningTitle')}:</span>
        <span>{headline}</span>
        {evidenceHref && (
          <a
            href={evidenceHref}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-2 font-semibold underline inline-flex items-center gap-0.5"
          >
            <span>{pick('查看证据', 'Evidence')}</span>
            <ExternalLink size={10} />
          </a>
        )}
      </div>
    </div>
  );
}

export function VerifiedDomainBadge({
  verification,
  fallbackUrl,
  onGuardedOpen,
  compact = false,
  compactLabel = false,
}: {
  verification?: DomainVerification | null;
  fallbackUrl?: string | null;
  onGuardedOpen?: (url: string, label: string) => void;
  compact?: boolean;
  compactLabel?: boolean;
}) {
  const { pick, t } = useI18n();
  const effectiveUrl = safeExternalUrl(verification?.current_url || fallbackUrl || undefined);
  const domain = verification?.canonical_root_domain || extractRootDomain(effectiveUrl || fallbackUrl);
  const currentDomain =
    verification?.current_root_domain || extractRootDomain(effectiveUrl || fallbackUrl) || domain;
  const status = verification?.status || (domain ? 'unverified' : 'none');

  if (status === 'none' && !domain) return null;

  const cls =
    status === 'verified'
      ? 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)] hover:brightness-95'
      : status === 'changed_alert'
        ? 'bg-[var(--rose-soft)] text-[var(--rose)] border-[var(--rose-border)] hover:brightness-95'
        : 'bg-[var(--surface-sub)] text-[var(--muted)] border-[var(--border)] hover:text-[var(--ink-2)]';

  const fullLabel =
    status === 'verified'
      ? `✓ ${t('sec.verifiedDomain')}: ${domain}`
      : status === 'changed_alert'
        ? `⚠ ${t('sec.changedDomain')}: ${verification?.previous_root_domain || '?'} → ${currentDomain}`
        : `${t('sec.unverifiedDomain')}: ${domain}`;
  const labelText = compactLabel
    ? status === 'verified'
      ? domain
        ? `✓ ${domain}`
        : pick('✓ 官网', '✓ Site')
      : status === 'changed_alert'
        ? pick('⚠ 域名突变', '⚠ Domain Alert')
        : domain
          ? domain
          : pick('官网 · 待核验', 'Site · Unverified')
    : fullLabel;

  const Icon =
    status === 'verified' ? ShieldCheck : status === 'changed_alert' ? ShieldAlert : Globe;

  const baseCls = `inline-flex items-center gap-1 border font-semibold transition-all ${
    compactLabel ? 'h-6 px-2 rounded-md text-xs' : compact ? 'rounded-md px-1.5 py-0.5 text-2xs' : 'rounded-md px-2 py-1 text-xs'
  } ${cls}`;

  const content = (
    <>
      <Icon size={compact ? 11 : 12} className="shrink-0" />
      <span className={compactLabel ? 'truncate max-w-[120px]' : 'truncate max-w-[200px]'}>{labelText}</span>
      {effectiveUrl && <ExternalLink size={10} className="shrink-0 opacity-75" />}
    </>
  );

  if (effectiveUrl && onGuardedOpen) {
    return (
      <button type="button" title={compactLabel ? fullLabel : pick('点击访问官方入口', 'Open official link')} data-testid="verified-domain-badge" data-domain-status={status} onClick={() => onGuardedOpen(effectiveUrl, domain || effectiveUrl)} className={baseCls}>
        {content}
      </button>
    );
  }
  if (effectiveUrl) {
    return (
      <a href={effectiveUrl} target="_blank" rel="noopener noreferrer" title={compactLabel ? fullLabel : undefined} data-testid="verified-domain-badge" data-domain-status={status} className={baseCls}>
        {content}
      </a>
    );
  }

  return (
    <span data-testid="verified-domain-badge" data-domain-status={status} title={compactLabel ? fullLabel : undefined} className={baseCls}>
      {content}
    </span>
  );
}

export function ExternalLinkGuardModal({
  pending,
  alert,
  domainVerification,
  onCancel,
  onProceed,
}: {
  pending: { url: string; label: string } | null;
  alert?: SecurityAlert | null;
  domainVerification?: DomainVerification | null;
  onCancel: () => void;
  onProceed: (url: string) => void;
}) {
  const { lang, pick, t } = useI18n();
  if (!pending) return null;

  const reason =
    (lang === 'en' ? alert?.headline_en : alert?.headline_zh) ||
    (domainVerification?.status === 'changed_alert'
      ? pick(
          `检测到官方根域名从 ${domainVerification.previous_root_domain || '原域名'} 突变为 ${domainVerification.canonical_root_domain || '新域名'}，存在钓鱼劫持风险。`,
          `Root domain changed from ${domainVerification.previous_root_domain || 'previous'} to ${domainVerification.canonical_root_domain || 'new'}.`
        )
      : pick(
          '该项目正处于高危安全熔断状态，外链可能指向钓鱼页面。',
          'This project has an active critical security alert.'
        ));

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-testid="external-link-guard-modal"
        className="w-full max-w-[440px] rounded-xl border-2 border-[var(--rose)] bg-[var(--surface-elev)] overflow-hidden shadow-2xl"
      >
        <div className="px-4 py-3 bg-[#DC2626] text-white flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert size={17} />
            <h3 className="text-title font-bold m-0">{t('sec.guardTitle')}</h3>
          </div>
          <button type="button" onClick={onCancel} className="p-1 rounded-md text-white/80 hover:text-white">
            <X size={15} />
          </button>
        </div>

        <div className="p-4 space-y-3.5">
          <div className="rounded-lg border border-[var(--rose-border)] bg-[var(--rose-soft)] p-3 text-sm text-[var(--rose)] font-medium">
            {reason}
          </div>
          <div className="space-y-1">
            <div className="text-xs font-semibold text-[var(--muted)]">
              {pick('即将访问的目标链接', 'Destination URL')}
            </div>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs mono-num text-[var(--ink)] break-all">
              {pending.url}
            </div>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="flex-1 h-9 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-sm font-semibold hover:opacity-90"
            >
              {t('sec.guardCancel')}
            </button>
            <button
              type="button"
              onClick={() => onProceed(pending.url)}
              className="h-9 px-3 rounded-lg border border-[var(--rose-border)] bg-[var(--surface)] text-[var(--rose)] text-xs font-semibold hover:bg-[var(--rose-soft)] whitespace-nowrap"
            >
              {t('sec.guardProceed')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
