<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/assets/logotext-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="public/assets/logotext-light.png">
  <img alt="Haptix — Next-Gen Passkey Smart Wallet for Solana Mobile" src="public/assets/logotext-dark.png" width="340" />
</picture>

<br /><br />

**Seedless. Biometric-Secured. Agent-Ready.**  
_Built specifically for the **Solana Mobile CLOCK IN Hackathon** &bull; Dedicated to **Solana Seeker**_

[![CLOCK IN Hackathon](<https://img.shields.io/badge/Hackathon-CLOCK%20IN%20(Solana%20Mobile)-00FF66?style=flat&logo=solana>)](https://solanamobile.radiant.nexus)
[![Target Device](https://img.shields.io/badge/Target-Solana%20Seeker-black?style=flat&logo=android)](https://solanamobile.com)
[![Solana dApp Store](https://img.shields.io/badge/Solana%20dApp%20Store-Live%20v1.0.2-14F195?style=flat&logo=solana)](https://publish.solanamobile.com)
[![CI](https://github.com/ritesh59697/haptix-mobile-app/actions/workflows/ci.yml/badge.svg)](https://github.com/ritesh59697/haptix-mobile-app/actions/workflows/ci.yml)
[![Tests](https://img.shields.io/badge/Tests-324%20Total%20%7C%20262%20No--Key-brightgreen?style=flat)](tests/)
[![License](https://img.shields.io/badge/License-MIT-white?style=flat)](LICENSE)

<br />

[Website](https://haptixwallet.xyz) &middot; [Download APK (v1.0.2)](https://github.com/ritesh59697/haptix-mobile-app/releases/download/v1.0.2/haptix-wallet.apk) &middot; [Web Vault (Co-Signer)](https://haptixwallet.xyz/vault.html) &middot; [Recovery Portal](https://haptixwallet.xyz/recover.html) &middot; [Pitch Video (70s)](https://youtu.be/9OnEFuHqNDY) &middot; [Devnet Program](https://explorer.solana.com/address/9wC1ok8d4PrBDG3TS7iyEu9QxMCYv6BKrdLb3q4yZbke?cluster=devnet)

<br />

_This is the Solana mobile wallet. The EVM passkey wallet for Robinhood Chain and Arbitrum is [haptix-evm](https://github.com/ritesh59697/haptix-evm)._

</div>

---

## New for Long Tail (Dec 2026): Tripwire

> **A stop-loss that can't trade without you.**
> Entered in the CoinGecko API × Superteam **Long Tail** hackathon, Seeker Mobile Apps track.

Tripwire is a **new, separate feature built from 1 Dec 2026**. It lives in its own dock tab and its own folders, and it shares no code paths with the passkey vault. Everything listed below was written for Long Tail; the rest of this README describes the pre-existing wallet.

**Who it is for:** a Seeker owner holding their SKR airdrop. On 5 Dec SKR fell 13.8% in a day (CoinGecko). Price apps tell you after it happens. Bots can sell for you, but only if you hand them your keys. Tripwire watches the line you draw, buzzes your phone the moment it breaks, and hands you the exit already routed. Your wallet still asks you to approve it.

|                          |                                                                                                                                                 |
| :----------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- |
| **APK**                  | [haptix-tripwire.apk (v1.1.0-tripwire)](https://github.com/ritesh59697/haptix-mobile-app/releases/download/v1.1.0-tripwire/haptix-tripwire.apk) |
| **Demo video (≤ 3 min)** | [youtu.be/4ihAKE6sv1E](https://youtu.be/4ihAKE6sv1E)                                                                                            |
| **Built from 1 Dec**     | `tools/tripwire/` (relay), `utils/tripwire/`, `components/tripwire/`, `constants/tripwire-config.ts`, Tripwire dock tab                         |

<p align="center">
  <img src="docs/assets/longtail/tripwire-1-search.png" width="23%" alt="Search a token (CoinGecko search)" />
  <img src="docs/assets/longtail/tripwire-2-arm.png" width="23%" alt="Draw the line on the CoinGecko chart and choose the exit" />
  <img src="docs/assets/longtail/tripwire-3-safety.png" width="23%" alt="Tripped: pre-trade safety check and Jupiter quote" />
  <img src="docs/assets/longtail/tripwire-4-confirmed.png" width="23%" alt="Swap confirmed on mainnet" />
</p>

### How it works

1. **Draw a line.** Search any Solana token (CoinGecko search). Trip on _24h drop_, _price below_, _price above_, or _pool liquidity below_. The suggested line comes from today's CoinGecko range, never a fixed number.
2. **Choose the exit.** Sell 25/50/100% to USDC, or buy a fixed USD amount.
3. **It trips.** The relay checks your tripwires against CoinGecko. The open tab checks every 30 s; in the background Android runs the check about every 15 min (WorkManager's floor). You get a high-priority notification.
4. **Pre-trade check.** Before quoting, Tripwire runs a safety check on CoinGecko on-chain data: GeckoTerminal trust score, liquidity in the top pools, mint and freeze authority, honeypot flag, top-10 holder share, developer holding, and pool age. A token that fails a blocking check **cannot be bought** through Tripwire. Exits are always allowed.
5. **One tap, your signature.** Jupiter routes the swap for your live balance. Your wallet (Seed Vault on Seeker, or any MWA wallet) signs and sends it over Mobile Wallet Adapter. Tripwire never holds a key.

### How CoinGecko API is used

All CoinGecko calls go through the relay (`tools/tripwire/tripwire-relay.js`), which adds the key from its environment (`CG_API_KEY`). **No key ships in the APK or the repo.** Without a key, the relay falls back to CoinGecko's keyless API and GeckoTerminal's public API.

| Feature                                                  | Endpoint                                                                                                                                                   |
| :------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Token search                                             | `/search`                                                                                                                                                  |
| Live price, 1h/24h/7d change, 24h range, 7-day sparkline | `/coins/markets`                                                                                                                                           |
| Solana mint + decimals for the swap                      | `/coins/{id}` (`detail_platforms.solana`)                                                                                                                  |
| 24h chart in the trade sheet                             | `/coins/{id}/market_chart`                                                                                                                                 |
| Price and 24h-drop tripwires                             | `/coins/markets` (batched per check)                                                                                                                       |
| Liquidity tripwires + top-pool liquidity                 | `/onchain/networks/solana/tokens/{mint}/pools`                                                                                                             |
| Pre-trade safety check                                   | `/onchain/networks/solana/tokens/{mint}/info` (`gt_score`, `mint_authority`, `freeze_authority`, `is_honeypot`, `holders`, `developer_holding_percentage`) |

Responses are cached per endpoint (TTLs in `tools/tripwire/tripwire-config.json`) and rate-limited per IP. Every screen that shows CoinGecko data carries "Data provided by CoinGecko", linked to coingecko.com, and so does every alert.

### How Solana Mobile is used

- **Mobile Wallet Adapter (dApp side):** `@solana-mobile/mobile-wallet-adapter-protocol-web3js` `transact()` → `authorize` on `solana:mainnet` → `signAndSendTransactions` for the Jupiter swap (`utils/tripwire/tripwire-mwa.ts`). On Seeker this opens Seed Vault, and you approve each swap there.
- Native Expo / React Native Android app, scaffolded from the Solana Mobile Expo template (first commit `bdb9604`).
- Android notifications + background task (`expo-notifications`, `expo-background-task`), and haptics when a tripwire trips.

### Run the relay locally

```bash
cp .env.example .env        # set CG_API_KEY on the relay host only
PORT=8799 node tools/haptix-relay.js
curl "localhost:8799/tw/safety?mint=SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3"
```

Point the app at it with `EXPO_PUBLIC_TRIPWIRE_RELAY_URL`. All Tripwire settings are in `constants/tripwire-config.ts` (app) and `tools/tripwire/tripwire-config.json` (relay).

---

## Hackathon Deliverables

| Deliverable           | Details & Links                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| :-------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Track & Target**    | Solana Mobile CLOCK IN Hackathon &bull; Dedicated to **Solana Seeker (Chapter 2)**                                                                                                                                                                                                                                                                                                                                                                       |
| **Solana dApp Store** | **Live & Published (v1.0.2 / Build 3)** &bull; Submission ID: `#344280197850` &bull; Package: `io.haptix.wallet` &bull; [Solana Mobile Publishing Portal](https://publish.solanamobile.com)<br />_Note: Published on the Solana dApp Store catalog (accessible on Solana Seeker/Saga devices). The portal link requires a publisher login; no public web listing URL is currently provided by the dApp Store. Smart contracts execute on Solana Devnet._ |
| **Android APK**       | [**Download haptix-wallet.apk (v1.0.2)**](https://github.com/ritesh59697/haptix-mobile-app/releases/download/v1.0.2/haptix-wallet.apk) &bull; EAS Build ID: [`d1a7544a`](https://expo.dev/accounts/ritesh5969/projects/haptix-wallet/builds/d1a7544a-1f49-47dc-a1c3-94c4be3ac105) &bull; Version Code: `3`<br />_Store compliance: Zero-config devnet gas auto-funding for reviewers (FUN-002) and minimal Android permissions (PER-001)._               |
| **Recovery Guide**    | [**Visual Guardian Recovery Guide**](docs/GUARDIAN_RECOVERY_GUIDE.md) &bull; On-chain lifecycle, timelock & veto walkthrough                                                                                                                                                                                                                                                                                                                             |
| **Live Web Demos**    | [**haptixwallet.xyz**](https://haptixwallet.xyz) (Primary) &bull; [**Web Vault (Co-Signer)**](https://haptixwallet.xyz/vault.html) &bull; [**Recovery Portal**](https://haptixwallet.xyz/recover.html) &bull; _(Fallback: [haptix-passkeys.vercel.app](https://haptix-passkeys.vercel.app))_                                                                                                                                                             |
| **Video Demos**       | [**70-Second Pitch**](https://youtu.be/9OnEFuHqNDY) &bull; [**3-Minute Technical Walkthrough**](https://youtu.be/kNsqykt4rfg)                                                                                                                                                                                                                                                                                                                            |
| **Pitch Deck & Docs** | [**Haptix_Pitch_Deck.pdf**](https://github.com/ritesh59697/haptix-mobile-app/releases/download/v1.0.1/Haptix_Pitch_Deck.pdf) &bull; [**Documentation**](https://docs.haptixwallet.xyz)                                                                                                                                                                                                                                                                   |
| **On-Chain Program**  | [`9wC1ok8d4PrBDG3TS7iyEu9QxMCYv6BKrdLb3q4yZbke`](https://explorer.solana.com/address/9wC1ok8d4PrBDG3TS7iyEu9QxMCYv6BKrdLb3q4yZbke?cluster=devnet) on Solana Devnet                                                                                                                                                                                                                                                                                       |
| **Test Verification** | **324 automated tests passing** across 14 suites (`npm test` with Devnet funder key) &bull; **262 tests without keys** (`npm run test:no-key`: no private key required; makes read-only calls to public devnet RPC)                                                                                                                                                                                                                                      |
| **Cloud Paymaster**   | [https://haptix-relay.onrender.com](https://haptix-relay.onrender.com) (Gas sponsorship relay &bull; _Render free tier_)                                                                                                                                                                                                                                                                                                                                 |

---

## Dev3pack Global Hackathon (Nov 27–29, 2026): What Was Built Before vs During

Haptix is a pre-existing Solana project. Dev3pack allows pre-existing code from your own Solana projects, as long as the README says what was built before vs during the hackathon. Commit hashes link each item to the history.

**Before the hackathon (Sep 20 – Nov 26, 2026)**

- **The wallet itself**, first built for the Solana Mobile CLOCK IN hackathon (table above):
  - the Anchor program on devnet;
  - the passkey (P-256) vault, the 2-of-2 quorum and the on-chain spend limit;
  - guardian recovery with a timelock and owner veto, and agent session keys;
  - the Android app, the web co-signer vault and the recovery portal.
- **Nov 22:**
  - The send sheet now counts the rolling 24-hour spend when deciding whether a transfer needs one passkey or two. Before, it only compared the single amount with the limit, so the chain could reject a send the app had approved (`2d22ae9`).
  - A Helius Privacy Rings devnet spike and a private-send plan (`3085a3a`, [plan](docs/PRIVATE_SEND_PLAN.md)).
- **Nov 26:** the auto-generated guardian key moved from plaintext AsyncStorage to SecureStore, and revealing it now needs biometrics (`144adc6`).

**During the hackathon (Nov 27–29)**

Private send with [Helius Privacy Rings](https://www.helius.dev/docs/privacy), step 1: proving the SDK can run inside the app. This work is on the branch [`feat/spr-hermes-probe`](https://github.com/ritesh59697/haptix-mobile-app/tree/feat/spr-hermes-probe). It stays off `main` until the on-device go/no-go, so the alpha SDK never ships in a release build.

- **In-app runtime probe:** a dev-only Settings screen ([`utils/spr-probe.ts`](https://github.com/ritesh59697/haptix-mobile-app/blob/feat/spr-hermes-probe/utils/spr-probe.ts)) that runs the SDK under the app's Hermes engine. It checks each piece separately:
  - which runtime features the SDK needs are present, and whether the WASM Poseidon hasher loads;
  - shielded key derivation and the prover's enclave attestation;
  - a funded devnet loop (register, deposit, private transfer with a remote proof), with the funds returned at the end.
- **Same code, verified under Node:** it passes 19/19 on devnet, so a failure on the phone points at the runtime, not the probe.
- **Android bundle fix:** the SDK's hasher uses `import.meta`, which Hermes can't parse, so it broke the whole Android build. `babel.config.js` turns on Expo's `import.meta` transform.

---

## Overview

Haptix is a risk-adaptive passkey smart wallet built natively for the Solana Mobile Stack (SMS) and the Solana Seeker (Chapter 2):

1. **Hardware-Backed Passkey Biometrics**: Integrates Android Credential Manager and the Secp256r1 hardware curve (`react-native-passkey`) for seedless, 1-tap biometric authentication backed by Android Keystore (StrongBox/TEE).
2. **Risk-Adaptive Spend Escalation**: Transfers &le; 0.10 SOL (or &le; 50 SKR) authorize instantly via single-tap phone biometrics. High-value transfers exceeding the threshold automatically escalate to require a 2-of-2 dual-device hardware quorum (mobile phone passkey + secondary Web Vault passkey).
3. **On-Chain Cryptographic Verification**: Signature verification and spending limits are enforced directly on-chain via Solana's native `Secp256r1SigVerify` precompile with instruction introspection. The passkey-signed payload explicitly commits to the recipient and transfer amount, preventing the paymaster or relay from diverting funds or modifying amounts. (Note: While a relay cannot alter or forge transactions, it can still delay or refuse to submit them.)
4. **Autonomous Agent Sessions**: Grants temporary, expenditure-capped session keys for automated agent interactions and swaps without triggering repetitive biometric prompts.
5. **Guardian Social Recovery & Panic Freeze**: Non-custodial 24-hour timelock recovery portal ([`recover.html`](https://haptixwallet.xyz/recover.html)) with instant on-chain panic freeze and owner 2-of-2 veto capabilities.

<br />

<div align="center">
  <img src="public/assets/quorum-dual-device-real.webp" alt="A 0.1500 SOL devnet transfer mid-quorum: the Android app shows This phone Approved and Second device Waiting, while the Web Vault co-signer shows the same transfer awaiting Authorize with Biometrics." width="760" style="max-width: 100%; border-radius: 8px;" />
  <p><strong>Left:</strong> the Android app on your phone. &nbsp;<strong>Right:</strong> the <a href="https://haptixwallet.xyz/vault.html">Web Vault</a> as it appears on your second device.</p>
  <p><em>Risk-Adaptive Spend Escalation, captured on devnet: 0.1500 SOL is over the 0.10 SOL threshold, so the phone signs first and holds at <strong>Waiting for second device</strong>. The same transfer then surfaces in the Web Vault on your second device, where a second passkey authorizes it and the transfer settles.</em></p>
</div>

---

### Signing & Policy Verification Flow

```mermaid
flowchart TD
    User(["User initiates transfer"]) --> Check{"Amount at or under threshold?<br/>0.10 SOL / 50 SKR"}

    %% Low-Risk Lane
    Check -- "Yes (micro-transfer)" --> P1["Primary biometric passkey<br/>Android Keystore (StrongBox/TEE)"]
    P1 --> Precompile1["Solana Secp256r1SigVerify<br/>precompile instruction"]
    Precompile1 --> Program1["Haptix smart program<br/>validate policy & execute transfer"]
    Program1 --> Confirmed(["Transaction settled on Solana"])

    %% Escalated Lane
    Check -- "No (high-value transfer)" --> Escalation["Risk escalation alert<br/>2-of-2 hardware quorum triggered"]
    Escalation --> P2A["1. Phone passkey biometrics<br/>Primary signature"]
    Escalation --> P2B["2. Web Vault passkey<br/>Secondary co-signature"]
    P2A --> Precompile2["Verify dual P-256 signatures<br/>instruction introspection"]
    P2B --> Precompile2
    Precompile2 --> Program2["Haptix smart program<br/>enforce dual quorum & settle"]
    Program2 --> Confirmed

    Relay["Cloud paymaster relay"] -.->|"Zero-SOL gas sponsorship"| Program1
    Relay -.->|"Zero-SOL gas sponsorship"| Program2
```

---

## Status & Operational Notes

- **Network Environment**: The smart contracts are deployed and verified on **Solana Devnet**. The mobile APK is published via the Solana Mobile Publishing Portal for catalog distribution, but all on-chain logic currently targets Devnet. Devnet tokens have no real value.
- **Security Audit Status**: The on-chain Anchor program and client cryptographic libraries are experimental hackathon implementations and have **not yet been audited** by a third-party security firm.
- **Paymaster Relay Infrastructure**: The zero-SOL gasless paymaster is hosted on Render's free tier. If the relay service has been idle, the initial request may experience a **30–50 second cold-start delay** while the container spins up. Subsequent transactions are typically fast once warm.
- **Hardware Passkey Support**: Android Credential Manager passkey signing relies on hardware-backed keystores (StrongBox/TEE). Hardware-backed key behavior cannot be verified on emulators, and Expo Go does not support custom native passkey modules; testing requires a physical Android device (Seeker, Saga, Pixel, Galaxy running Android 9+).
- **Devnet Fee-Funder Key**: Preview builds ship a devnet-only fee-funder key (`EXPO_PUBLIC_*`) so reviewers get zero-config gas. It is a throwaway devnet keypair with no authority over any user wallet. Production builds (DEV_MODE=false) must not include it.

---

## Repository Architecture

```
haptix-mobile-app/
├── app/                            # Expo Router file-based navigation
│   ├── (tabs)/                     # Main authenticated tab views
│   │   ├── index.tsx               # Smart wallet dashboard & navigation
│   │   └── settings/               # Spending limits, recovery, security
│   ├── sign-in.tsx                 # Onboarding & passkey registration
│   └── _layout.tsx                 # Root layout & providers
├── components/                     # UI design system components
│   ├── haptix/                     # Haptix brand components & wallet views
│   │   ├── haptix-wallet-screen.tsx# Main wallet dashboard & expanded send
│   │   ├── haptix-floating-dock.tsx# Floating dock navigation
│   │   └── haptix-icons.tsx        # Vector icon library (Lucide / Rune)
│   └── ui/                         # Reusable animated components
├── public/                         # Web applications & static assets
│   ├── index.html                  # Official landing page, threat models & FAQ
│   ├── vault.html                  # Live Web Vault (2-of-2 hardware multisig client)
│   ├── recover.html                # Social Guardian timelock recovery web portal (Live)
│   └── assets/                     # Brand graphics, vector marks & media
├── utils/                          # Cryptography, PDA derivation & RPC clients
│   ├── haptix-passkey.ts           # Secp256r1 hardware passkey signing
│   ├── haptix-client.ts            # Anchor instruction builder & account parser
│   └── secp256r1-instruction.ts    # Native Secp256r1 precompile serializer
├── tests/                          # 14-suite automated integration test harness
│
└── haptix_program/                 # On-Chain Anchor 0.31 Solana Smart Contract
    ├── programs/haptix_program/    # Rust program implementation
    │   └── src/
    │       ├── instructions/       # Transfer, Quorum, Agent, Recovery instructions
    │       ├── secp256r1.rs        # Precompile instruction introspection
    │       ├── state/              # Wallet account layout & spend policies
    │       └── lib.rs              # Program entrypoint
    ├── tests/                      # Anchor integration test suite
    └── Anchor.toml                 # Anchor configuration & Devnet deployment
```

---

## Quick Start

### Prerequisites

- **Node.js**: Node 20+ (CI and EAS use `22.14.0`) &bull; **Rust**: 1.75+ (tested on `rustc 1.95.0`)
- **Solana / Agave CLI**: Solana/Agave CLI 2.x or newer (tested on `3.1.13`)
- **Anchor**: Anchor 0.31.1
- **Android Environment**: Android Studio with Android SDK (API 34/35) and **JDK 17** (required for `npx expo run:android`).
- **Target Device**: Physical Android device (Android 9+ / API 28+) with biometric screen lock (or Solana Seeker / Saga). Hardware-backed keystore behavior cannot be verified on standard emulators.
- **Environment Configuration**:
  ```bash
  cp .env.example .env
  ```
  `EXPO_PUBLIC_HAPTIX_DEV_MODE=true` is pre-configured in preview builds for fee sponsorship and devnet faucet drip. Set `EXPO_PUBLIC_HAPTIX_DEVNET_RPC_URL` to a dedicated RPC to avoid public rate-limits.

### Mobile App

```bash
# 1. Install dependencies
npm install

# 2. Run test suite without private keys (12 suites, 262 assertions; no private key required; makes read-only calls to public devnet RPC)
npm run test:no-key

# 3. Or run the full test suite including live Devnet on-chain execution (14 suites, 324 assertions)
npm test

# 4. Start Expo development server (for native dev client)
npx expo start

# 5. Build standalone Android APK with EAS
npx eas-cli build -p android --profile preview
```

### Smart Program (`haptix_program`)

- **Program ID**: `9wC1ok8d4PrBDG3TS7iyEu9QxMCYv6BKrdLb3q4yZbke` (Solana Devnet)
- **Precompile**: `Secp256r1SigVerify1111111111111111111111111`

```bash
cd haptix_program
anchor build
anchor test
```

---

## Automated Test Suite (324 Total &bull; 262 Without Keys)

The cryptographic pipeline, on-chain program, and spend policies are verified by an automated integration test harness (324 assertions across 14 suites with a funded Devnet key, or 262 assertions across 12 suites with no private key required):

```bash
# Run the 12 suites that require no private key (262 assertions; makes read-only calls to public devnet RPC)
npm run test:no-key

# Run all 14 suites including live Devnet on-chain execution (324 assertions)
npm test
```

- **Cryptography & Precompile**: Secp256r1 signature encoding, low-S canonical form, instruction introspection offsets.
- **On-Chain Policies**: Spend threshold escalation, 2-of-2 hardware quorum, and Seeker SKR token rules.
- **Social Recovery**: 24-hour timelock execution, guardian authorization, and owner veto on live Solana Devnet.

> **Note on Devnet tests**: The two on-chain suites (`recovery-devnet.test.ts` and `set-spend-threshold.test.ts`, totaling 62 assertions) execute live transactions against Solana Devnet and will exit with an error if `EXPO_PUBLIC_HAPTIX_FUNDER_KEY` is not set or lacks > 0.5 Devnet SOL for rent. To run tests without any funder key, use `npm run test:no-key` (12 suites, 262 passing assertions; no private key required; makes read-only calls to public devnet RPC).

---

## Design Principles

- **Minimalist Monochrome**: Precision typography, dark tones, and subtle hairline borders—no neon or generic cliches.
- **Physical Haptics**: Tactile feedback on navigation, percentage chips, and biometric passkey authorization.
- **Monospace Geometry**: Tabular figures and rolling counters to prevent jarring layout jumps.

---

## License

This project is open-source and licensed under the [MIT License](LICENSE).

---

Built by [Ritesh](https://x.com/Ritesh5969) &bull; Follow [@HaptixWalllet](https://x.com/HaptixWalllet)
