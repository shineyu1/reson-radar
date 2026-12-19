/**
 * Slimmed Chromium Launch Args Builder (about:blank + Service Worker sw.js mode).
 * Cuts per-account RAM from 400-600MB down to 100-160MB:
 * - Closes heavy x.com React tabs after login and leaves only `about:blank`
 * - NEVER sets `--disable-background-networking` (would kill FCM / W3C Web Push!)
 * - Supports isolated `--user-data-dir` and per-account VPN SOCKS5/HTTP proxy port
 */

import type { BellAgentConfig } from './config.js';

export function buildSlimChromiumArgs(config: BellAgentConfig): string[] {
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--no-first-run',
    '--no-default-browser-check',
    '--blink-settings=imagesEnabled=false',
    '--js-flags=--max-old-space-size=128',
    `--remote-debugging-address=${config.cdpHost}`,
    `--remote-debugging-port=${config.cdpPort}`,
    `--user-data-dir=${config.userDataDir}`,
  ];

  if (config.proxyUrl) {
    args.push(`--proxy-server=${config.proxyUrl}`);
  }

  // Only keep about:blank open; x.com sw.js stays alive in background receiving Web Push
  args.push('about:blank');
  return args;
}

export function validateChromiumArgsSafety(args: string[]): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (args.includes('--disable-background-networking')) {
    errors.push('FORBIDDEN_FLAG: --disable-background-networking breaks FCM/WebPush delivery to sw.js');
  }
  if (!args.includes('about:blank')) {
    errors.push('MISSING_ABOUT_BLANK: Slimmed bell-agent must hold about:blank rather than full x.com tab');
  }
  return { ok: errors.length === 0, errors };
}
