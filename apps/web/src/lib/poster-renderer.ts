import { sanitizeUserCopy } from './copy-guard';
import { formatFollowers, formatLocalDateTime, formatShortChain } from './format';
import type { ProjectDetail, ProjectSummary } from '../types/api';

export type PosterPreset = 'vertical' | 'horizontal';

const PRESETS: Record<PosterPreset, { w: number; h: number }> = {
  vertical: { w: 1080, h: 1440 },
  horizontal: { w: 1200, h: 675 },
};

const VETO_FALLBACK: Record<string, { zh: string; en: string }> = {
  kyc_required: { zh: '需KYC', en: 'KYC Required' },
  geo_restricted: { zh: '地区受限', en: 'Geo-Restricted' },
  lockup_required: { zh: '需锁仓', en: 'Lockup' },
  fcfs_limited: { zh: 'FCFS抢额', en: 'FCFS Cap' },
};

/**
 * Word-aware canvas text wrapper:
 * Keeps intact ASCII words/tickers/numbers (`USDC`, `$29.00`, `48h`) together on one line,
 * while wrapping CJK characters smoothly and gracefully breaking only oversized tokens.
 */
export function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const normalized = text.replace(/\r?\n/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!normalized) return [];
  const tokens = normalized.match(/[A-Za-z0-9$_.+-]+|\s+|[^\sA-Za-z0-9$_.+-]/g) || [];
  const lines: string[] = [];
  let cur = '';
  let consumed = 0;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!cur && /^\s+$/.test(tok)) {
      consumed += tok.length;
      continue;
    }
    const candidate = cur + tok;
    if (ctx.measureText(candidate).width <= maxWidth) {
      cur = candidate;
      consumed += tok.length;
      continue;
    }

    if (cur) {
      lines.push(cur.trimEnd());
      cur = '';
      if (lines.length >= maxLines) break;
      if (/^\s+$/.test(tok)) {
        consumed += tok.length;
        continue;
      }
    }

    if (ctx.measureText(tok).width <= maxWidth) {
      cur = tok;
      consumed += tok.length;
    } else {
      for (const ch of Array.from(tok)) {
        if (ctx.measureText(cur + ch).width > maxWidth && cur) {
          lines.push(cur);
          cur = ch;
          if (lines.length >= maxLines) break;
        } else {
          cur += ch;
        }
        consumed += ch.length;
      }
      if (lines.length >= maxLines) break;
    }
  }

  if (cur && lines.length < maxLines) {
    lines.push(cur.trimEnd());
  }

  if (lines.length === maxLines && consumed < normalized.length) {
    let last = lines[maxLines - 1].trimEnd();
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    lines[maxLines - 1] = `${last}…`;
  }
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function renderPosterCanvas(
  canvas: HTMLCanvasElement,
  item: ProjectDetail | ProjectSummary,
  preset: PosterPreset,
  lang: 'zh' | 'en'
) {
  const { w, h } = PRESETS[preset];
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const isEn = lang === 'en';
  const detail = item as ProjectDetail;
  const isCritical = Boolean(
    (item.security_alert?.active && item.security_alert.level === 'critical') ||
      item.domain_verification?.status === 'changed_alert'
  );
  const pad = preset === 'vertical' ? 68 : 56;
  const sans = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';

  ctx.fillStyle = '#F8F9FB';
  ctx.fillRect(0, 0, w, h);

  drawRoundedRect(ctx, pad - 16, pad - 16, w - (pad - 16) * 2, h - (pad - 16) * 2, 24);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = isCritical ? '#FECACA' : '#E4E7EC';
  ctx.stroke();

  // Top brand strip with Reson Resonance Aperture emblem
  const logoX = pad + 12;
  const logoY = pad + 8;
  drawRoundedRect(ctx, logoX, logoY, 34, 34, 9);
  ctx.fillStyle = '#11101C';
  ctx.fill();
  const cx = logoX + 17;
  const cy = logoY + 17;
  ctx.strokeStyle = '#8B74FF';
  ctx.lineWidth = 2.1;
  ctx.lineCap = 'round';
  for (const r of [11, 7.2]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, Math.PI, Math.PI * 1.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 0.5);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(cx, cy, 2.8, 0, Math.PI * 2);
  ctx.fillStyle = '#34D399';
  ctx.fill();

  ctx.fillStyle = '#0F172A';
  ctx.font = `700 28px ${sans}`;
  ctx.fillText('Reson', pad + 56, pad + 34);

  ctx.fillStyle = '#64748B';
  ctx.font = `500 20px ${sans}`;
  ctx.fillText(isEn ? 'Early Web3 Project & Risk Brief' : 'Web3 早期项目与聪明钱共振速报', pad + 158, pad + 33);

  const gradeText = item.locked ? `${item.grade} · Pro` : `${item.grade} · ${item.signal_score}`;
  const pillW = 140;
  drawRoundedRect(ctx, w - pad - pillW - 12, pad + 2, pillW, 42, 12);
  ctx.fillStyle = '#ECFDF5';
  ctx.fill();
  ctx.strokeStyle = '#A7F3D0';
  ctx.stroke();
  ctx.fillStyle = '#047857';
  ctx.font = `700 22px ${sans}`;
  ctx.fillText(gradeText, w - pad - pillW + 16, pad + 30);

  let y = pad + 106;

  if (isCritical) {
    drawRoundedRect(ctx, pad + 12, y - 34, w - (pad + 12) * 2, 54, 12);
    ctx.fillStyle = '#DC2626';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 22px ${sans}`;
    ctx.fillText(
      isEn ? 'SECURITY ALERT: Verify official channels before interacting' : '高危安全熔断：切勿盲签或点击可疑外链',
      pad + 32,
      y
    );
    y += 58;
  }

  // Project Title & Meta
  ctx.fillStyle = '#0F172A';
  ctx.font = `800 ${preset === 'vertical' ? 46 : 40}px ${sans}`;
  ctx.fillText(sanitizeUserCopy(item.display_name || item.handle).slice(0, 28), pad + 12, y);
  y += 42;

  ctx.fillStyle = '#64748B';
  ctx.font = `600 24px ${sans}`;
  const metaParts = [
    item.handle ? `@${item.handle}` : '',
    formatShortChain(item.chain),
    item.followers_now != null ? `${formatFollowers(item.followers_now)} ${isEn ? 'followers' : '粉'}` : '',
    item.smart_circle?.total_count
      ? `${item.smart_circle.total_count} ${isEn ? 'circle signals' : '圈层共振'}`
      : '',
  ].filter(Boolean);
  ctx.fillText(metaParts.join('  ·  '), pad + 12, y);
  y += 48;

  // One-liner
  const oneLiner = sanitizeUserCopy(
    (isEn ? item.one_liner_en || item.one_liner_zh : item.one_liner_zh) ||
      (isEn ? 'Early Pre-TGE project under active verification.' : '早期潜力项目，持续跟踪与核验中。')
  );
  ctx.fillStyle = '#334155';
  ctx.font = `500 ${preset === 'vertical' ? 28 : 24}px ${sans}`;
  const summaryLines = wrapCanvasLines(ctx, oneLiner, w - (pad + 12) * 2, preset === 'vertical' ? 3 : 2);
  for (const line of summaryLines) {
    ctx.fillText(line, pad + 12, y);
    y += preset === 'vertical' ? 42 : 34;
  }
  y += preset === 'vertical' ? 22 : 16;

  // Key cards
  const stageMs = detail.milestones?.find((m) => m.status !== 'ended') || item.next_milestone;
  const stageLabel = stageMs
    ? sanitizeUserCopy(isEn ? stageMs.stage_name_en || stageMs.stage_name_zh : stageMs.stage_name_zh)
    : isEn
      ? 'Pre-TGE Early Watch'
      : '早期跟踪阶段';
  const ecoText = [formatShortChain(item.chain), stageLabel].filter(Boolean).join(' · ') || stageLabel;
  const vetos = (item.veto_badges || [])
    .filter((b) => b.state === 'yes')
    .map((b) => {
      const code = b.code || b.key || '';
      return isEn
        ? b.label_en || VETO_FALLBACK[code]?.en || code
        : b.label_zh || VETO_FALLBACK[code]?.zh || code;
    });
  const riskText =
    vetos.length > 0
      ? vetos.join(' · ')
      : isEn
        ? 'No KYC / Geo-block veto flagged so far'
        : '暂未发现需 KYC / 地区受限等硬性门槛';

  const contentW = w - (pad + 12) * 2;
  const boxW = preset === 'horizontal' ? (contentW - 24) / 2 : contentW;

  const drawInfoBox = (bx: number, by: number, bw: number, bh: number, title: string, body: string, accent: string) => {
    drawRoundedRect(ctx, bx, by, bw, bh, 16);
    ctx.fillStyle = '#F3F5F8';
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.font = `700 20px ${sans}`;
    ctx.fillText(title, bx + 24, by + 40);
    ctx.fillStyle = '#0F172A';
    ctx.font = `600 23px ${sans}`;
    const maxBodyLines = Math.max(2, Math.floor((bh - 78) / 35));
    const bLines = wrapCanvasLines(ctx, body, bw - 48, maxBodyLines);
    bLines.forEach((bl, idx) => ctx.fillText(bl, bx + 24, by + 82 + idx * 35));
  };

  if (preset === 'horizontal') {
    drawInfoBox(pad + 12, y, boxW, 138, isEn ? 'ECOSYSTEM & STAGE' : '所属生态与阶段', ecoText, '#2563EB');
    drawInfoBox(pad + 12 + boxW + 24, y, boxW, 138, isEn ? 'RISK & VETO CHECK' : '排雷与准入核验', riskText, '#D97706');
  } else {
    // Rebalance 4 proportional vertical cards down to footer without empty void
    const footerTop = h - pad - 44;
    const availH = Math.max(660, footerTop - y - 16);
    const gap = 22;
    const unitH = Math.floor((availH - gap * 3) / 4.4);
    const playH = Math.floor(availH - gap * 3 - unitH * 3);

    const steps = ((isEn && detail.gameplay?.steps_en?.length ? detail.gameplay.steps_en : detail.gameplay?.steps_zh) || []).slice(0, 3);
    const stepsText = steps.length
      ? steps.map((s, i) => `${i + 1}. ${s}`).join('  ')
      : sanitizeUserCopy(
          (isEn ? detail.gameplay?.profit_logic_en || detail.gameplay?.profit_logic_zh : detail.gameplay?.profit_logic_zh) ||
            (isEn ? 'Follow official X & verified domain for next milestone window.' : '持续关注官方通道与核验入口，等待关键节点开启。')
        );

    const nextMs = detail.milestones?.find((m) => m.status !== 'ended') || item.next_milestone;
    const circleTotal = item.smart_circle?.total_count ?? 0;
    const circleInst = item.smart_circle?.top_tier_count ?? 0;
    const circlePart = circleTotal > 0
      ? isEn
        ? `${circleTotal} circle signals (${circleInst} tier-1 institutional)`
        : `共 ${circleTotal} 个圈层共振（含 ${circleInst} 个头部机构/生态信号）`
      : isEn
        ? 'Early watch signal tracked'
        : '已纳入早期雷达信号跟踪';
    const windowPart = nextMs
      ? `${isEn ? nextMs.stage_name_en || nextMs.stage_name_zh : nextMs.stage_name_zh} · ${formatLocalDateTime(nextMs.starts_at, lang)}`
      : isEn
        ? 'Next window: TBA'
        : '下一窗口：待官方披露';
    const domainPart =
      item.domain_verification?.status === 'verified' && item.domain_verification.canonical_root_domain
        ? ` · ${isEn ? 'Verified' : '核验官链'}: ${item.domain_verification.canonical_root_domain}`
        : '';

    drawInfoBox(pad + 12, y, contentW, unitH, isEn ? 'ECOSYSTEM & STAGE' : '所属生态与阶段', ecoText, '#2563EB');
    y += unitH + gap;
    drawInfoBox(pad + 12, y, contentW, unitH, isEn ? 'RISK & VETO CHECK' : '排雷与准入核验', riskText, '#D97706');
    y += unitH + gap;
    drawInfoBox(pad + 12, y, contentW, playH, isEn ? 'QUICK PLAYBOOK' : '极简参与要点', stepsText, '#059669');
    y += playH + gap;
    drawInfoBox(
      pad + 12,
      y,
      contentW,
      unitH,
      isEn ? 'CIRCLE RESONANCE & WINDOW' : '圈层共振与时间窗',
      `${circlePart} · ${windowPart}${domainPart}`,
      '#6D28D9'
    );
  }

  // Footer
  ctx.fillStyle = '#94A3B8';
  ctx.font = `500 20px ${sans}`;
  ctx.fillText(
    isEn
      ? 'Generated by Reson · Objective Research, Not Financial Advice'
      : '由 Reson 生成 · 客观情报核验，不构成投资建议',
    pad + 12,
    h - pad - 8
  );
  ctx.fillStyle = '#64748B';
  ctx.fillText(new Date().toISOString().slice(0, 10), w - pad - 132, h - pad - 8);
}
