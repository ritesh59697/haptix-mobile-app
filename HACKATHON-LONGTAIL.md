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

## Status (2026-12-05, second pass)

Done, on `feat/longtail-tripwire`:

- [x] Relay module `tools/tripwire/`, tested locally against live CoinGecko data.
- [x] App: Tripwire tab, alerts and background checks, MWA signer, Jupiter swap, safety gate. `tsc` is clean.
- [x] CoinGecko attribution on the existing token market stats; the static fallback figures there are removed.
- [x] README section "New for Long Tail", plus the `.env.example` entries.
- [x] EAS profile `longtail`: blanks the funder key and the keyed RPC (every EAS environment carries both). Build `ff056a04` succeeded and is saved as `haptix-tripwire-test.apk` (gitignored). A grep of its bundle found no funder key, Helius key or CoinGecko key.
- [x] Video narration voiced with Kokoro am_michael (87.5 s, 8 scenes): `docs/video-longtail/` (audio in `out/`, gitignored).
- [x] Submission draft: `docs/LONGTAIL-SUBMISSION.md`.

Blocked on the user:

- [x] **Relay deploy.** Render's haptix-relay now builds from `feat/longtail-tripwire` (Dec 5). `CG_API_KEY` is set there; `/tw/meta` reports `keyed:true` and `/tw/safety` returns on-chain pool data.
- [x] **Device test and recordings (vivo V2321, Dec 9).** Search, arm, trip alert, safety check, Jupiter quote and the MWA swap all work on device. Phantom connects but would not show a signing sheet for the swap (the request cancelled); Solflare signed it. Takes are in `docs/video-longtail/out/footage` (gitignored).
- [x] **Mainnet demo swap:** 0.007121708 SOL for 0.441008 USDC through Jupiter, signed in Solflare, finalized: https://solscan.io/tx/3jYiHtDTeBiuTVJsKneCgHURq9F7DSPTH1poBj6ZEhLqzQQZaPTCUWuasoECSJrH2PRQzzFmPsx2CNqt1DrbovtL
- [ ] Rebuild the APK after the relay deploy (the test APK predates commit 13fa8a9), publish a GitHub release, and fill the links in the README and the submission draft.
- [x] Final video assembled (100 s, captions burned in, Whisper-checked): `docs/video-longtail/out/final.mp4` (not uploaded; rebuild with `assemble.py`). Open: upload it and fill the link, publish the APK built from 1d8bcb8 (the release still has the b2d49e6 build).
- [ ] Not done yet: no Android SDK on this Mac, so builds go through EAS (free queue). The MWA client and walletlib compiled together on EAS without a conflict.

Note: this branch was cut from `feat/spr-hermes-probe`, which is 20 commits ahead of main (unmerged privacy work). A merge to main would carry that work too.
