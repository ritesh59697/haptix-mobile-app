# Long Tail submission text: Seeker Mobile Apps track

_Draft. The user submits it on Superteam Earn. Fill in the three links before submitting._

**Project:** Tripwire in Haptix
**One-liner:** A stop-loss that can't trade without you.
**Repo:** https://github.com/ritesh59697/haptix-mobile-app (branch: feat/longtail-tripwire; APK release: v1.1.0-tripwire)
**APK:** https://github.com/ritesh59697/haptix-mobile-app/releases/download/v1.1.0-tripwire/haptix-tripwire.apk
**Demo video (≤ 3 min):** https://youtu.be/4ihAKE6sv1E (unlisted, 1:41)

## What it is
Tripwire lets you draw a line on any Solana token's CoinGecko data: a 24h drop, a price floor or ceiling, or pool liquidity. When the line breaks, your phone buzzes with the exit already prepared. Before quoting, it runs a pre-trade safety check on CoinGecko on-chain data, and it refuses to prepare buys into tokens that fail a blocking rule. Jupiter routes the swap, and your own wallet (Seed Vault on Seeker, or any MWA wallet) signs it through Mobile Wallet Adapter. Nothing trades without your approval, and no key ever leaves your wallet.

## Who it's for
Seeker owners holding SKR and other long-tail Solana tokens. On 5 Dec 2026 SKR fell about 14% in a day (CoinGecko). Holders found out from a chart, after the fact. Auto-sell bots would have needed their keys.

## How CoinGecko is used (core of the feature)
- `/search`, `/coins/markets` and `/coins/{id}`: token search, live price and 24h range, the 7-day sparkline, and the Solana mint and decimals the swap uses.
- `/coins/{id}/market_chart`: the 24h chart in the trade sheet, with the tripwire drawn across it.
- `/coins/markets` (batched) drives the price and 24h-drop triggers. `/onchain/.../tokens/{mint}/pools` drives the liquidity triggers.
- `/onchain/.../tokens/{mint}/info` powers the safety check: GT score, mint and freeze authority, honeypot flag, holder distribution and developer holding.
- Every call goes through our relay, which holds the key. The APK and the repo contain no key. Attribution appears on every screen and every alert.

## How Solana Mobile is used
- Native Expo / React Native Android app, scaffolded from the Solana Mobile Expo template.
- Mainnet proof: a live exit swap signed over MWA, finalized: https://solscan.io/tx/3jYiHtDTeBiuTVJsKneCgHURq9F7DSPTH1poBj6ZEhLqzQQZaPTCUWuasoECSJrH2PRQzzFmPsx2CNqt1DrbovtL
- dApp-side Mobile Wallet Adapter: `transact` → `authorize` on solana:mainnet → `signAndSendTransactions`.
- Android notifications with a background check, plus haptics when a tripwire trips.

## Built during the hackathon (from 1 Dec)
Haptix (a passkey smart wallet) existed before. Tripwire is new and separate: `tools/tripwire/`, `utils/tripwire/`, `components/tripwire/`, `constants/tripwire-config.ts`, and the Tripwire dock tab. See the README section "New for Long Tail".
