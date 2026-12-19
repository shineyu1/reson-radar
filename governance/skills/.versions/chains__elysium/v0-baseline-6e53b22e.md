---
id: chain-elysium
title: Elysium (HyperEVM L2) War-Room Playbook
scope: chain:elysium
version: 1.0.0
max_chars: 6000
summary: Cold vertical-tier (24h patrol) playbook for Elysium (Chain ID 99901, HyperEVM settlement, native HYPE gas) and its core hubs.
---

# Elysium (HyperEVM L2) War-Room Playbook

## 1. Chain Profile & Cadence
- **Chain Slug**: `elysium` | **Chain ID**: `99901` | **Heat Tier**: `cold` | **Patrol Cadence**: every 24 hours (auto-escalates if activity surges).
- **Core Thesis**: High-throughput Arbitrum Orbit + Conduit G2 L2 by Kinetiq settling to HyperEVM with native `HYPE` gas and HyperCore / HIP-3 graduation pipeline.

## 2. Core Native Hubs (Protected From False Rejection)
- ALLOW: Official ecosystem hubs `@enter_elysium`, `@ascendlaunch`, `@kalosfun`, and `@boxa_elysium` as first-class L1/L2 vertical signal hubs (never auto-reject as non-scout project accounts).
- Monitor linked public Telegram channels (`hyperliquid_announcements` and Elysium ecosystem channels) for launches announced on Telegram before X.

## 3. Official Anchors & Day-0 Safety
- Verify canonical HyperEVM-to-Elysium bridges, native `HYPE`/`kHYPE` asset addresses, and official RPC endpoints against `chain_rosters.official_anchors_json`.
- Flag unverified third-party bridges or spoofed `HYPE` wrapper contracts immediately as Day-0 security alerts.
