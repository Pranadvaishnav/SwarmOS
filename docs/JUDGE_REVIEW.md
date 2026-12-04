# SwarmOS - independent judge review (ETHGlobal Agentic Markets, ENS + Tachi tracks)

Reviewer stance: skeptical, 10-minute pass then a deeper pass. Reviewed: README, PARTNERS, DEMO_SCRIPT, SECURITY, EVIDENCE, STATE, 4 screenshots, contracts/SwarmSettlement.sol, apps/server/src/identity.ts, deployments/*.json, tests/security/REPORT.md, live `/healthz`, `/api/infra`, `/api/version`, `/` (HTML).
Not done: I did not drive the live UI in a browser (a headless launch was blocked by the tool sandbox), and I did not open the explorer pages (client-rendered SPA; EVIDENCE.md itself notes hashes are not in the HTML). Tx hashes were checked for internal consistency only (README/EVIDENCE vs deployments/*.json: deploy, smoke and duplicate-revert hashes match exactly). I did not confirm them on-chain.

## Live app facts
- `/healthz` 200 in 0.7 s. `/api/infra`: ENS enabled (sepolia, swarmos.eth, issuing), settlement enabled (tachi-signet, settlement 0xdbe9...0404, token 0x662F...a260, escrowCapacity 500 tSWARM), planner llm gemini-3.1-flash-lite. These match the docs.
- `/api/version` = commit `3a8769f`, built 2026-12-04T22:51Z. Git HEAD is `6bedf5c` ("Security: fix escrow leak on cancel, job:create race, escrow over-reservation, error-text key leak, journal/settle race"). **The public site is running the build from before the High-severity fixes P1 and P2.** See red flags.

## Scores (0-10)

| Criterion | Weight | Score | Weighted |
|---|---|---|---|
| Originality | 25% | 7 | 1.75 |
| Polish | 20% | 7 | 1.40 |
| Sponsor usage - ENS | 10% | 7 | 0.70 |
| Sponsor usage - Tachi | 10% | 7 | 0.70 |
| Working / testable | 15% | 7 | 1.05 |
| Significance | 10% | 4 | 0.40 |
| Memorability | 10% | 7 | 0.70 |
| **Total** | 100% | | **6.70 / 10** |

(Sponsor usage is 20% combined, split 10/10 here.)

**Originality - 7.** "Scan a QR, your phone becomes a paid, ENS-named worker for an LLM-planned job" is a clear, demoable idea, and the ENS-subname-per-device plus on-chain-escrowed per-device payout combination is not common. But volunteer browser compute (SETI@home, Golem, Folding in a tab) is a known category, and the workload is a single hardcoded Mandelbrot kernel that has no real demand. The "agent" is one LLM call that picks split weights; the product is a scheduler with an LLM front end.

**Polish - 7.** The owner dashboard screenshot is genuinely good: identity/payment/planner chips, orchestrator-and-device graph, honest pending vs confirmed payout rows with a tx link, agent log, QR. The mobile worker screen is clean and uses honest language ("Lend your device", Start/Stop sharing). Docs are unusually candid. Deductions: the committed `landing-desktop.png` was captured mid-fade-in and is nearly black, which is the first image a judge sees. The in-screenshot QR points to `http://localhost:8795` with a warning banner. The worker screen shows "0%" progress on a tile. README has a duplicated table row (planner and compute-loop rows appear twice) and stale statements: README says "the deploy is being updated" and DEMO_SCRIPT says the public URL runs an OLD revision, while EVIDENCE says it was redeployed. EVIDENCE.md's top sections still say "ENS: _none yet_" and "Not yet deployed". STATE.md has a stale "In flight" list.

**ENS - 7.** Real Sepolia usage, beyond a vanity name: parent registered, a PermissionedResolver, per-device subnames issued at runtime, ENSIP-11 multichain `addr` for the Tachi coin type, ENSIP-26 agent-context/endpoint, custom `swarmos.*` text records, live resolve gating eligibility, payout address snapshotted from ENS, and a ROLE_SET_TEXT scoped-permission demo with real txs. This is more ENS surface than most entries. Weaknesses: (1) it is a self-referential registry. The coordinator issues the names, writes the records, then reads them back; ENS adds no trust the server did not already have, and "identity" is just a row the server minted. (2) No ownership proof: P10 in the repo's own report says any worker can claim any ENS name and impersonate it in the UI. (3) Per-device subname minting is unauthenticated on a public site and spends issuer gas with no global cap (P10). (4) The permission demo's key claim is weaker than it sounds: grant is resolver-wide per key, and the `setAddress` rejection is an `eth_call` simulation, not a broadcast (disclosed).

**Tachi - 7.** Complete and honest: tSWARM + SwarmSettlement deployed on Signet, VTXO boarding done, escrow -> per-worker payout (unique receipt id, per-job ceiling, coordinator-only) -> refund, a real on-chain duplicate revert, receipt-status-1 gating for `confirmed`, a write-ahead settlement journal, per-job sat cost measured (185 + 110N sats), and the Tachi/viem address-derivation gotcha documented. The contract is small and reads correctly. Weaknesses: the contract is a generic escrow-and-payout box that could run on any EVM chain; nothing leverages Bitcoin or Tachi specifically (no BTC-denominated pay, no VTXO/Bitcoin-native angle). Payments per job are about 0.01 tSWARM per worker, with one payout per (job, worker) after the job, not streaming. The coordinator can pay any address within the budget (acknowledged). Known open P8: a paid-but-journaled-failed mis-report after restart.

**Working / testable - 7.** The strongest part is the evidence trail: several full paid runs (local, public, drop-one) with independently re-verified receipts and balances, 121-check adversarial suite, 47+ server tests, one-command e2e that drives real headless browsers. Live endpoints respond and match claims. Deductions: a judge cannot easily test it. Joining a second device requires them to scan a QR, the worker (any joiner) triggers real Sepolia txs, and the job rate-limit (5 per 10 min per room, 30/h global) means a busy judging window can exhaust the playground. Physical multi-device test is still "pending" in the docs; the "phone" in screenshots is a headless browser or unclear (the label `my-phone` is a user-typed name). No demo video exists ("script only. No video has been recorded").

**Significance - 4.** Honest but small. The workload is a toy, spot-checking 24 pixels is not verification (the repo says so), the coordinator is a single trusted party that holds the keys, and 64 tiles finish in 0.6 s on two browsers, which is not a case for distributing anything. "A thousand computers" is aspirational; tested on 2 browsers on one machine. The interesting future (generic verifiable workloads, real pricing, trustless settlement) is not here.

**Memorability - 7.** "Scan a QR and your phone gets an ENS name and gets paid in Bitcoin-Signet test tokens while it draws a fractal" is a clean visual story, and the tagline is strong. Honest-limits framing helps trust.

## (a) Top 5 improvements in under 6 hours, ordered by impact per hour

1. **Redeploy HEAD now (about 20 min).** The public site runs 3a8769f, before fixes for P1 (cancel never refunds escrow) and P2 (job:create race orphaning escrow). Both are documented in your own public report, and both let a visitor lock the 500 tSWARM funder allowance. Redeploy, confirm `/api/version` shows `6bedf5c` (or later), run one paid job, record it in EVIDENCE.md. Highest impact per minute by a wide margin.
2. **Record the 3-4 minute video (about 1.5 h).** Demo script exists; no video. Judges at this level decide from the video. Record a real phone + laptop against the public URL, show a Sepolia subname tx and a Tachi payout tx on screen, and use the drop-one clip (now has evidence, so the "optional" shot is allowed). Verify the explorers render first.
3. **Fix the docs contradictions and the first impression (about 45 min).** Re-capture `landing-desktop.png` (it is nearly black), remove the duplicate README table rows, update the README/DEMO_SCRIPT/EVIDENCE statements that still say "old revision", "being updated", "ENS none yet", "Not yet deployed", and clear STATE's "In flight". A judge who finds the docs disagreeing with each other will discount the evidence.
4. **Close the cheap abuse paths on the public site (about 1.5 h).** Add a global cap/rate limit on ENS issuance per IP and per hour (P10: unauthenticated Sepolia gas spend), room TTL/eviction (P9: one client fills `MAX_ROOMS=200`), and a clearly visible "playground quota remaining" so a judge hitting the rate limit sees a reason rather than a failure. This protects the demo during judging.
5. **Make ENS carry real trust, at least once (about 2 h).** Cheapest credible step: make the worker prove ownership of a claimed ENS name (sign a nonce with the key that matches the name's `addr`), or have the worker sign the payout address claim so the identity is not just a row the server minted. Even a single signed-challenge path that rejects a spoofed name turns "ENS as database" into "ENS as identity", and closes P10's impersonation. If there is no time, state in README that ENS here is coordinator-issued and the spoof limitation, in the ENS section rather than only in the security report.

Honorable mention (about 1 h): add an on-screen "Verified on-chain" link per payout that opens a Tachi explorer page that actually renders, and show `receiptUsed` and contract state read live in the UI. It would let a judge verify payments without trusting the app.

## (b) Red flags

- **Stale public deployment with known High-severity bugs.** Live commit 3a8769f predates the P1/P2 fixes in 6bedf5c. The fix commit message and tests/security/REPORT.md publicly describe exactly how to drain the funder allowance (create+cancel loop). This is the most serious issue because judges will hit the public URL. Redeploy.
- **Public docs contradict each other on the deployment state** (README "being updated", DEMO_SCRIPT "OLD revision", EVIDENCE "Not yet deployed" vs "LIVE VERIFIED"). Not fraud, but reads as sloppy evidence.
- **No demo video**, and **no physical multi-device run** ("Pending" in README). The "phone" in the screenshots is not established as a physical phone; the evidence runs are two headless Edge profiles on one machine. Do not let the video or submission text imply a thousand devices or phones unless shown.
- **"Verifies every result" on the landing page and "verifies, and pays" framing vs. 24-pixel spot-check.** The landing page says "verifies every result". The honest footer and README clarify that it is probabilistic sampling, not proof. The headline claim is stronger than the mechanism; change "verifies every result" to "spot-checks every tile".
- **ENS identity is coordinator-minted and spoofable (P10)**, so statements like "worker identity comes from live ENS" are true but over-read as trustless identity. README does disclose a related limitation but only the security report discloses the spoofing.
- **Open known issues P8 (paid but journaled as failed after restart), P9 (room-fill DoS), P10 (unauthenticated Sepolia issuance gas spend)** exist on the public site. Low risk of disqualification, but a judge reading the report will try them.
- **Tx hashes:** consistent within repo; I did not confirm on-chain. Explorer pages are SPA and do not show hashes in HTML, so a judge with a text-only check cannot easily verify. No fabricated data found in the code paths I read (only `Math.random` is for ids and a label fallback; no simulated workers or timers faking compute). Rejections that are `eth_call` simulations are labelled SIMULATED in the evidence, which is the right behavior.
- Secrets: nothing leaked in the docs I read; `/api/infra` and `/api/version` expose only public addresses and the commit hash.

## (c) One-sentence memory

"The team that turned a phone into a paid, ENS-named fractal worker over a QR code, with receipts on Bitcoin Signet, and was refreshingly honest that the coordinator is centralized and the spot-check is not proof."
