/**
 * Resend HTTPS Email Mailer (Zero External Dependencies).
 * Works over HTTPS port 443 — bypasses cloud VPS outbound SMTP port 25/465/587 blocks cleanly.
 */

export interface ResendConfig {
  apiKey: string;
  from: string;
  configured: boolean;
}

export function resolveResendConfig(env: Record<string, string | undefined> = process.env): ResendConfig {
  const apiKey = String(env.RESEND_API_KEY || '').trim();
  const from = String(env.RESEND_FROM || env.SMTP_FROM || 'Reson <onboarding@resend.dev>').trim();
  return { apiKey, from, configured: Boolean(apiKey) };
}

export async function sendEmailOtpViaResend(options: {
  to: string;
  code: string;
  ttlMinutes?: number;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
}): Promise<{ ok: true; message_id: string; to: string }> {
  const cfg = resolveResendConfig(options.env ?? process.env);
  if (!cfg.configured) {
    throw new Error('RESEND_API_KEY is not configured');
  }
  const safeCode = String(options.code || '').trim();
  const mins = Math.max(1, Number(options.ttlMinutes) || 10);
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  const subject = `[Reson] 登录验证码 ${safeCode} / Sign-in Code`;
  const text = [
    `您的 Reson 登录验证码是：${safeCode}`,
    `该验证码在 ${mins} 分钟内有效，请勿泄露给任何人。`,
    '',
    `Your Reson sign-in verification code is: ${safeCode}`,
    `This code expires in ${mins} minutes. Please do not share it with anyone.`,
  ].join('\n');

  const html = `
    <div style="font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#11131A;">
      <h2 style="margin:0 0 12px;font-size:18px;">Reson 登录验证码</h2>
      <p style="margin:0 0 16px;font-size:14px;color:#4B5563;">请在登录框中输入以下 6 位一次性验证码（${mins} 分钟内有效）：</p>
      <div style="font-size:28px;font-weight:700;letter-spacing:6px;padding:16px 20px;background:#F3F0FF;border:1px solid #DDD6FE;border-radius:10px;color:#6E56CF;text-align:center;">
        ${safeCode}
      </div>
      <p style="margin:16px 0 0;font-size:12px;color:#6B7280;">如非本人操作请忽略本邮件。Reson 永不向您索要钱包私钥或助记词。</p>
    </div>
  `.trim();

  const resp = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: cfg.from,
      to: [options.to],
      subject,
      text,
      html,
    }),
    signal: AbortSignal.timeout(12_000),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Resend HTTP ${resp.status}: ${errText.slice(0, 180)}`);
  }
  const data = (await resp.json().catch(() => ({}))) as { id?: string };
  return { ok: true, message_id: String(data.id || `resend_${Date.now()}`), to: options.to };
}
