import type { FormEvent } from 'react';
import { useI18n } from '../lib/i18n';

interface PushChannelAddFormsProps {
  showAddFeishu: boolean;
  showAddTg: boolean;
  busy: boolean;
  feishuLabel: string;
  feishuUrl: string;
  feishuSecret: string;
  tgLabel: string;
  tgBotToken: string;
  tgChatId: string;
  tgTopicId: string;
  onChangeFeishuLabel: (v: string) => void;
  onChangeFeishuUrl: (v: string) => void;
  onChangeFeishuSecret: (v: string) => void;
  onChangeTgLabel: (v: string) => void;
  onChangeTgBotToken: (v: string) => void;
  onChangeTgChatId: (v: string) => void;
  onChangeTgTopicId: (v: string) => void;
  onCloseFeishu: () => void;
  onCloseTg: () => void;
  onSubmitFeishu: (e: FormEvent) => void;
  onSubmitTg: (e: FormEvent) => void;
}

export function PushChannelAddForms({
  showAddFeishu, showAddTg, busy,
  feishuLabel, feishuUrl, feishuSecret, tgLabel, tgBotToken, tgChatId, tgTopicId,
  onChangeFeishuLabel, onChangeFeishuUrl, onChangeFeishuSecret,
  onChangeTgLabel, onChangeTgBotToken, onChangeTgChatId, onChangeTgTopicId,
  onCloseFeishu, onCloseTg, onSubmitFeishu, onSubmitTg,
}: PushChannelAddFormsProps) {
  const { pick } = useI18n();

  return (
    <>
      {showAddFeishu && (
        <form
          onSubmit={onSubmitFeishu}
          data-testid="feishu-add-form"
          className="rounded-xl border border-[var(--brand-border)] bg-[var(--surface)] p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-semibold text-[var(--ink)]">{pick('接入飞书群自定义机器人（Pro）', 'Connect Feishu Group Webhook (Pro)')}</span>
            <span className="text-[11px] text-[var(--muted)]">{pick('飞书群右上角「设置」→「群机器人」→「添加自定义机器人」复制 Webhook 地址', 'Copy webhook URL from Feishu group bot settings')}</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <input
              type="text"
              placeholder={pick('备注名称（如 飞书投研群）', 'Label (e.g. Alpha Group)')}
              value={feishuLabel}
              onChange={(e) => onChangeFeishuLabel(e.target.value)}
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-3 text-xs focus:outline-none focus:border-[var(--brand)]"
            />
            <input
              type="url"
              required
              placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
              value={feishuUrl}
              onChange={(e) => onChangeFeishuUrl(e.target.value)}
              className="sm:col-span-2 h-9 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-3 text-xs mono-num focus:outline-none focus:border-[var(--brand)]"
            />
            <input
              type="password"
              data-testid="feishu-secret-input"
              placeholder={pick('签名 Secret（选填，开启后可防伪造）', 'Signing secret (optional)')}
              value={feishuSecret}
              onChange={(e) => onChangeFeishuSecret(e.target.value)}
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-3 text-xs mono-num focus:outline-none focus:border-[var(--brand)]"
            />
          </div>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[11px] text-[var(--muted)]">
              {pick('保存后请先点「发测试」验证连通；凭据仅掩码回显，服务端配置密钥后加密存储。', 'Run Test after saving; credentials are masked and encrypted at rest when server key is set.')}
            </span>
            <div className="flex gap-2">
              <button type="button" onClick={onCloseFeishu} className="h-8 px-3 rounded-lg text-xs text-[var(--muted)] hover:text-[var(--ink)]">
                {pick('取消', 'Cancel')}
              </button>
              <button type="submit" disabled={busy} className="h-8 px-4 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold">
                {busy ? pick('保存中…', 'Saving…') : pick('保存并连通', 'Connect')}
              </button>
            </div>
          </div>
        </form>
      )}

      {showAddTg && (
        <form
          onSubmit={onSubmitTg}
          data-testid="tg-custom-add-form"
          className="rounded-xl border border-[var(--brand-border)] bg-[var(--surface)] p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-semibold text-[var(--ink)]">
              {pick('高级选项 · 接入自己的 Telegram 机器人（Pro）', 'Advanced · Connect Your Own Telegram Bot (Pro)')}
            </span>
            <span className="text-[11px] text-[var(--muted)]">{pick('在 @BotFather 创建 Bot 拿到 Token；私聊 @userinfobot 获取个人 Chat ID，或群 ID（-100 开头）', 'Get token from @BotFather & Chat ID from @userinfobot')}</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <input
              type="text"
              placeholder={pick('备注名称（如 我的 TG 提醒）', 'Label (e.g. My TG Bot)')}
              value={tgLabel}
              onChange={(e) => onChangeTgLabel(e.target.value)}
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-3 text-xs focus:outline-none focus:border-[var(--brand)]"
            />
            <input
              type="password"
              required
              placeholder="Bot Token (123456:ABC...)"
              value={tgBotToken}
              onChange={(e) => onChangeTgBotToken(e.target.value)}
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-3 text-xs mono-num focus:outline-none focus:border-[var(--brand)]"
            />
            <input
              type="text"
              required
              placeholder="Chat ID (如 123456789 或 -100...)"
              value={tgChatId}
              onChange={(e) => onChangeTgChatId(e.target.value)}
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-3 text-xs mono-num focus:outline-none focus:border-[var(--brand)]"
            />
            <input
              type="text"
              placeholder={pick('Topic ID（选填，群聊话题标签）', 'Topic ID (optional)')}
              value={tgTopicId}
              onChange={(e) => onChangeTgTopicId(e.target.value)}
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-3 text-xs mono-num focus:outline-none focus:border-[var(--brand)]"
            />
          </div>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[11px] text-[var(--muted)]">
              {pick('自带 Bot 不占官方 Bot 绑定，但会占用自定义通道配额；保存后请先发测试。', 'Custom bots use your custom channel quota; run Test after saving.')}
            </span>
            <div className="flex gap-2">
              <button type="button" onClick={onCloseTg} className="h-8 px-3 rounded-lg text-xs text-[var(--muted)] hover:text-[var(--ink)]">
                {pick('取消', 'Cancel')}
              </button>
              <button type="submit" disabled={busy} className="h-8 px-4 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold">
                {busy ? pick('保存中…', 'Saving…') : pick('保存并连通', 'Connect')}
              </button>
            </div>
          </div>
        </form>
      )}
    </>
  );
}
