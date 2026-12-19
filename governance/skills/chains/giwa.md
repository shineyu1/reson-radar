---
id: chain-giwa
title: GIWA (Upbit / Dunamu L2) War-Room Playbook
scope: chain:giwa
version: 1.0.0
max_chars: 6000
summary: Hot-tier (6h patrol) playbook for GIWA (Upbit/Dunamu L2, Chain ID 91342 testnet -> mainnet launch eve), native launchpads, and pre-mainnet anti-phishing defense.
---

# GIWA (Upbit / Dunamu L2) War-Room Playbook

## 1. Chain Profile & Cadence
- **Chain Slug**: `giwa` | **Chain ID**: `91342` (Sepolia Testnet, Mainnet Launch Eve) | **Heat Tier**: `hot` | **Patrol Cadence**: every 6 hours.
- **Core Thesis**: Ethereum L2 incubated by Upbit / Dunamu (`https://giwa.io`), currently in high-velocity testnet sprint ahead of mainnet launch with intense native launchpad, DEX, and Korean consumer-crypto activity.

## 2. Official Anchors & Native Ecosystem Hubs (Protected)
- ALLOW: Official anchors `@GIWA_by_Upbit` and `@giwachain`, plus verified native ecosystem hubs and launchpads `@gama_giwa`, `@numencash`, `@deuslaunch`, `@jumak_app`, and `@mapaegiwa`.
- Verify explorer (`https://sepolia-explorer.giwa.io`) and RPC (`https://sepolia-rpc.giwa.io`) against `chain_rosters.official_anchors_json`.
- Track L1 official/BD handles and L2 native founder/operator handles for cross-endorsement on stealth GIWA-native launches.

## 3. Pre-Mainnet Anti-Phishing Redline
- BLOCK: Fake "GIWA Mainnet Bridge", "GIWA Token Claim", or "Upbit GIWA Airdrop" phishing sites and wallet-drainer domains prior to an official mainnet launch announcement from `@GIWA_by_Upbit` / Dunamu.
- Flag any unverified claim/bridge contract or impersonator account claiming mainnet is already live as an immediate Day-0 security alert (`security_circuit_breaker`).
