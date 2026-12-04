# Blockers

| # | Severity | Blocker | Attempted | Next action |
|---|---|---|---|---|
| 1 | med | Deadline per human: Sun 2026-12-06 19:00 EST. 19:00 EST = 2026-12-07 05:30 IST (00:00 UTC), not 12-06 17:30 IST. Planning against the EARLIER reading until clarified | — | Human: confirm which |
| 2 | high | Sepolia ETH (~0.01 suffices; 0.1 arranged) for 0xe3f3EA5d7E6F20709Aa9C708c66Cb54AF0F9eD49. ENSv2 registration fee is mintable MockUSDC (no ETH cost beyond gas) | balance 0 | Human funds → architect runs register-parent.ts |
| 3 | high | Tachi signet sats for coordinator + funder. Faucet faucet.tachibtc.com/signet is behind a Cloudflare challenge; NO official doc states its address format (checked docs.tachibtc.com evm/tutorial, SDK README; Tachi MCP needs a bearer token). Official non-faucet route = Taurus Vault deposit of signet BTC | balances 0 | Human: open faucet in browser, report which address field it asks for (see Tachi funding note in chat) |
| 4 | resolved | Gemini key present (named `Gemini_API_Key`; server now normalises casing — on Railway name it `GEMINI_API_KEY`) | live call verified | — |
| 5 | med | Railway account + project for public deploy | config ready | Human: create project / `railway login` |
