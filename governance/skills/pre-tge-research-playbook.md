---
id: pre-tge-research-playbook
title: Pre-TGE 4-Element Gameplay & Pure-Chinese Research Playbook
scope: global
version: 2.0.0
max_chars: 6000
summary: Standards for 4-element gameplay, ongoing milestones, pure-Chinese output, and clean external user copy.
---

# Pre-TGE 4-Element Gameplay & Pure-Chinese Research Playbook

## 1. Universal 4-Element Gameplay Standard
Every featured or tracked project report must clearly answer four practical trader questions without filler:
1. **Entry Cost & Threshold**: Explicit capital requirement, estimated gas, and hidden platform/protocol fees.
2. **Concise Mechanism & Rules Summary (80–150 Chinese chars)**: Write ONE dense, plain-language paragraph explaining what the project does, its live participation/reward mechanism (e.g., hit vs. miss outcomes, points/buyback/airdrop rules, quotas, fees), and current status. NEVER write generic numbered beginner tutorials ("1. Prepare wallet 2. Visit official website 3. Follow Twitter").
3. **Return Logic**: How early participants capture value (points, genesis NFT, allowlist, public sale discount, LP yield).
4. **Core Risk**: Specific, evidence-backed risk (unlock overhang, high FDV, sybil clawback, unaudited contract, unverified team).

## 2. Milestone & Calendar Hygiene
- Extract multi-stage timelines (`Allowlist`, `Testnet`, `Early Bird`, `Public Mint`, `TGE`) into `project_milestones`.
- Always represent dates concretely (e.g., `2026-11-28 20:00 UTC` / `11月28日 20:00`). Never output relative time words (`今日`, `明天`, `today`, `tomorrow`).
- If a campaign has `starts_at` in the past and `ends_at` is null (e.g., ongoing testnet or open points season), set `status = 'ongoing'`, NEVER `ended`.
- Preserve `previous_starts_at` whenever a project reschedules a window so users see strikethrough schedule shifts.

## 3. Four Hard Veto Badges (Known-Only)
Populate `kycRequired`, `geoRestricted`, `lockupRequired`, and `fcfsCap` strictly as `true`, `false`, or `null` (unknown). Never guess `false` without evidence.

## 4. External Copy & Pure-Chinese Discipline
- Produce crisp, high-signal pure Chinese (`zh`) ONLY for all pool tiers (including `observation`); do NOT generate parallel English translations in LLM output.
- Strip all internal pipeline vocabulary and never disclose private smart-account handles; describe signal backing strictly by circle tier (Top VC / Ecosystem Core / Veteran Trader).
- Reject video URLs; read key schedule/CA details from attached `photos` posters when available.
