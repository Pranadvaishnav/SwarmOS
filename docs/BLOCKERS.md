# Blockers

| # | Severity | Blocker | Attempted | Next action |
|---|---|---|---|---|
| 1 | med | Deadline per human: Sun 2026-12-06 19:00 EST. 19:00 EST = 2026-12-07 05:30 IST (00:00 UTC), not 12-06 17:30 IST. Planning against the EARLIER reading until clarified | — | Human: confirm which |
| 2 | high | Sepolia ETH (~0.01 suffices; 0.1 arranged) for 0xe3f3EA5d7E6F20709Aa9C708c66Cb54AF0F9eD49. ENSv2 registration fee is mintable MockUSDC (no ETH cost beyond gas) | balance 0 | Human funds → architect runs register-parent.ts |
| 3 | high | Tachi: faucet delivered ON-CHAIN signet BTC (unconfirmed at 2026-12-05 check: coordinator 200,000 sats, funder 100,000 sats via mempool.space signet API); Tachi RPC shows 0 VTXOs → boarding/confirmation path under investigation | Tachi agent resolving | none yet |
| 4 | resolved | Gemini key present (named `Gemini_API_Key`; server now normalises casing — on Railway name it `GEMINI_API_KEY`) | live call verified | — |
| 5 | high | Railway: CLI 5.71 logged in, but `railway init` → "Free plan resource provision limit exceeded" (account has 2 projects). railway.json (Config as Code) deprecated after 2026-12-01 → removed; Dockerfile auto-detected | tried `railway init --name swarmos` | HUMAN: upgrade plan, free a project slot, or approve an alternative host |
