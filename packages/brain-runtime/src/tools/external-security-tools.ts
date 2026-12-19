/**
 * External Vision OCR & Adversarial Security Mastra Tools (`vision_ocr`,
 * `detect_prompt_injection`, `verify_claim_domain`).
 */

import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import {
  detectPhishingClaimRisk,
  detectPromptInjection,
  sanitizeFastLaneTweetLinks,
  wrapUntrustedExternalData,
} from '@reson/tools';
import { trimToolPayload } from '../payload-trimmer.js';
import { redactError } from '../redaction.js';
import { runPosterVisionOcr } from '../vision.js';
import type { ExternalToolsDeps } from './external-tools.js';

export function createExternalSecurityMastraTools(deps: ExternalToolsDeps) {
  const { config, gateway, collector } = deps;

  const visionOcrTool = createTool({
    id: 'vision_ocr',
    description: 'Extract text/schedule/CA/rules from a static poster image (imageUrl or local imagePath). Strictly rejects videos.',
    inputSchema: z.object({
      image_url: z.string().optional(),
      image_path: z.string().optional(),
      prompt: z.string().optional(),
    }),
    execute: async (input) => {
      const res = await runPosterVisionOcr(config, gateway, {
        imageUrl: input.image_url,
        imagePath: input.image_path,
        prompt: input.prompt,
      });
      if (res.errorCode === 'VIDEO_REJECTED') collector.videosRejectedCount += 1;
      collector.recordToolCall('vision_ocr', res.ok);
      if (res.ok) {
        const wrapped = wrapUntrustedExternalData(res.content, { source: 'poster_vision_ocr' });
        if (wrapped.injection.autoScamVerdict) collector.promptInjectionDetected = true;
        collector.addContractRef({
          sourceType: 'tool_result',
          ...(input.image_url && /^https?:\/\//i.test(input.image_url) ? { url: input.image_url } : {}),
          refId: `vision_ocr:${res.modelId}`,
          capturedAt: new Date(config.nowFn()).toISOString(),
          excerpt: res.content.slice(0, 300),
          toolOk: true,
        });
        return trimToolPayload({
          ok: true,
          modelId: res.modelId,
          latencyMs: res.latencyMs,
          promptInjectionDetected: wrapped.injection.detected,
          extractedWrapped: wrapped.wrapped.slice(0, 2400),
        });
      }
      return trimToolPayload({
        ok: false,
        error_code: res.errorCode,
        error: redactError(res.error || 'Vision OCR failed'),
      });
    },
  });

  const detectPromptInjectionTool = createTool({
    id: 'detect_prompt_injection',
    description: 'Scan external text for HIDDEN INSTRUCTIONS / prompt injection attacks and wrap in <untrusted_external_data>.',
    inputSchema: z.object({
      source: z.string().default('external'),
      text: z.string(),
    }),
    execute: async (input) => {
      const result = detectPromptInjection(input.text);
      if (result.autoScamVerdict) collector.promptInjectionDetected = true;
      collector.recordToolCall('detect_prompt_injection', true);
      collector.addContractRef({
        sourceType: 'tool_result',
        refId: `prompt_injection_scan:${input.source}`,
        capturedAt: new Date(config.nowFn()).toISOString(),
        excerpt: result.detected ? `Detected: ${result.matches.map((m) => m.rule).join(', ')}` : 'No injection detected',
        toolOk: true,
      });
      return trimToolPayload(result);
    },
  });

  const verifyClaimDomainTool = createTool({
    id: 'verify_claim_domain',
    description: 'Check outbound claim/mint URLs against locked canonical_root_domain and flag phishing/hijack risk.',
    inputSchema: z.object({
      handle: z.string().min(1),
      text: z.string().default(''),
      urls: z.array(z.string()).default([]),
      locked_root_domain: z.string().default(''),
      replies_locked: z.boolean().default(false),
    }),
    execute: async (input) => {
      const linkCheck = sanitizeFastLaneTweetLinks(input.text, input.urls, input.locked_root_domain, {
        isRepliesLocked: input.replies_locked,
      });
      const phishing = detectPhishingClaimRisk(input.text, input.urls, {
        handle: input.handle,
        canonical_root_domain: input.locked_root_domain,
      });
      collector.recordToolCall('verify_claim_domain', true);
      collector.addContractRef({
        sourceType: 'tool_result',
        refId: `domain_check:${input.handle}`,
        capturedAt: new Date(config.nowFn()).toISOString(),
        excerpt: `foreign=${linkCheck.foreignDomainDetected}, phishing=${phishing.phishingRisk}`,
        toolOk: true,
      });
      return trimToolPayload({ ok: true, linkCheck, phishing });
    },
  });

  return {
    vision_ocr: visionOcrTool,
    detect_prompt_injection: detectPromptInjectionTool,
    verify_claim_domain: verifyClaimDomainTool,
  };
}
