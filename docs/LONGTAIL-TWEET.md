# Tweet drafts (Long Tail)

## Short (fits 280, attach final.mp4 natively)

Stop-losses shouldn't need your keys.

Tripwire in Haptix: a line on any Solana token's @coingecko_api data. When it breaks, your Seeker buzzes with the exit swap ready. Your wallet signs. Nothing trades without you.

Real mainnet swap in the demo. @superteam Long Tail
github.com/ritesh59697/haptix-mobile-app

## Long post (X Premium, or as a thread)

Stop-losses shouldn't need your keys.

On 5 Dec SKR fell ~14% in a day. Holders found out from a chart, after the fact. Auto-sell bots would have needed their keys.

So I built Tripwire into Haptix, for the @coingecko_api x @superteam Long Tail hackathon (Seeker Mobile Apps track):

- Draw a line on any Solana token: price floor or ceiling, a 24h drop, or pool liquidity
- When it breaks, your phone buzzes with the exit swap already prepared
- Before quoting, a safety check on CoinGecko onchain data (GT score, mint/freeze authority, honeypot flag, holder concentration). Buys into tokens that fail a blocking rule aren't prepared
- Jupiter routes the swap; your own wallet (Seed Vault or any MWA wallet) signs it
- Nothing trades without your approval, and no key leaves your wallet

CoinGecko data drives everything: search, live price, 24h chart, liquidity and the safety check, all through a relay that holds the key, so the APK ships with none.

Real mainnet swap, finalized: https://solscan.io/tx/3jYiHtDTeBiuTVJsKneCgHURq9F7DSPTH1poBj6ZEhLqzQQZaPTCUWuasoECSJrH2PRQzzFmPsx2CNqt1DrbovtL

Demo: https://youtu.be/4ihAKE6sv1E
Code: https://github.com/ritesh59697/haptix-mobile-app/tree/feat/longtail-tripwire
APK: https://github.com/ritesh59697/haptix-mobile-app/releases/tag/v1.1.0-tripwire
