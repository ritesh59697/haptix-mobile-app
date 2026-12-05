# Long Tail (CoinGecko API × Superteam): Seeker Mobile Apps track

## Deadlines
- **Submissions close 2026-12-15 23:59:59 UTC** (from the listing's page data). Target: submit by Dec 14.
- **Free CoinGecko Analyst key: claim by 2026-12-12 23:59 UTC** at https://tally.so/r/4arjxO. This is the user's step (use the work email). The key goes in the relay's environment only, as `CG_API_KEY`.
- Results announced 2026-12-22.

## Rules that bind us
- Only work from Dec 1 counts. An existing app needs a new, clearly separate feature, described in the README.
- CoinGecko data must be core to the feature and attributed wherever it is shown.
- No key in the APK or the repo: calls go through the relay (`tools/tripwire/`).
- Native Android. The app must connect and sign through MWA or Seeker Connect, and judges run that flow on the APK.
- Needs a public repo, an APK linked from the README, a video of 3 minutes or less, and a README with `.env.example`, "How CoinGecko API is used", "How Solana Mobile is used" and 2–4 screenshots.
- Disqualifiers: claimed integrations that aren't in the code, leaked keys, fabricated results.

## Decisions
- **Feature: Tripwire.** "A stop-loss that can't trade without you." Price, 24h-drop and pool-liquidity tripwires run on CoinGecko data. When one trips, the phone buzzes with a Jupiter swap already prepared, plus a pre-trade safety check from CoinGecko on-chain data (GT score, liquidity, mint/freeze authority, holders, pool age). The check refuses buys that fail a blocking rule. Exits are always allowed.
- **Signing goes through the dApp-side MWA client (`@solana-mobile/mobile-wallet-adapter-protocol-web3js`), not the passkey vault.** Haptix's own MWA module is wallet-side and devnet-only, and Jupiter routes only on mainnet. So the swap is signed by the user's mainnet wallet (Seed Vault, Phantom, etc.). This changes the original brief's "existing signing".
- **Template:** the repo's first commit (bdb9604, 2026-09-20) is the Solana Mobile Expo boilerplate ("Mobile Expo Boilerplate", `@wallet-ui/react-native-web3js`). The template rule is likely met, but we still ask (see below).
- **The relay is stateless.** The free Render host sleeps, so tripwires live on the phone and get posted to `/tw/check`. Background checks run through expo-background-task (Android has a 15-minute floor). The open tab polls every 30s.
- With no key, the relay falls back to CoinGecko's keyless API and GeckoTerminal's public on-chain API.

## Telegram question (for the user to post; not posted)
> Hi! Haptix started from the Solana Mobile Expo template (first commit is the template boilerplate) and is a passkey wallet from before Dec 1. For Long Tail we're adding a new, separate feature from Dec 1: CoinGecko-driven price/liquidity tripwires with a one-tap Jupiter exit, signed by the user's wallet through MWA (dApp-side `transact`). Two checks: (1) does an existing app scaffolded from the template qualify with a new feature like this? (2) Is signing via MWA to an external wallet (Seed Vault/Phantom) what you want for "connect and sign", given the app itself is also a wallet?

## Status (2026-12-05)
Done, on branch `feat/longtail-tripwire`:
- [x] Relay module `tools/tripwire/` (proxy, cache, rate limit, safety scoring, stateless check). Tested locally against live data: SKR is down 13.8% today, so a 10% tripwire fires.
- [x] App: Tripwire dock tab (`components/tripwire/`), store, notifications and background task, MWA signer, and Jupiter quote/swap (`utils/tripwire/`). `tsc` is clean.

Not done:
- [ ] Native build and device test: no phone on adb. The MWA client native module may conflict with walletlib in `modules/haptix-mwa`.
- [ ] Deploy the relay with `CG_API_KEY`. Needs the user's OK and the Render env var.
- [ ] Mainnet demo swap: the user signs it with their own small funds.
- [ ] Add CoinGecko attribution to the existing price screens (`haptix-prices.ts` falls back to static prices; don't label those as CoinGecko).
- [ ] README section, `.env.example` entries, brand kit (`brand/`), screenshots.
- [ ] APK with no `EXPO_PUBLIC_*` secrets, then grep the bundle to confirm.
- [ ] Demo video (Kokoro, am_michael) and submission text.

Note: this branch was cut from `feat/spr-hermes-probe`, which is 20 commits ahead of main (unmerged privacy work).
