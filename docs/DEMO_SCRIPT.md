# SwarmOS demo script (3 to 4 minutes)

Status: **script only. No video has been recorded.** Everything below must be re-checked against the live system on the day of recording. Facts are cited to docs/EVIDENCE.md.

Tagline: **Your agent. A thousand computers.**

## Pre-recording checklist

- [ ] **Revision.** The public Railway URL (https://swarmos-production.up.railway.app) runs the ENS- and Tachi-enabled revision per EVIDENCE.md "Public deployment with ENS + Tachi". Before recording, open `/api/version` and note the commit, and confirm `/api/infra` shows ENS and settlement enabled. If HEAD has moved since that deploy, redeploy first or say on screen which revision is running.
- [ ] **Infra.** Open `/api/infra` and confirm the identity (ENS) and payments (settlement) sections show enabled, with the planner set to `llm` and `gemini-3.1-flash-lite`. If either shows disabled with a reason, do not record the payout section.
- [ ] **Keys.** `.env` present with test keys only; no key values on screen. Coordinator and funder wallets hold enough test sats for a job (EVIDENCE: coordinator 198,352 sats remaining at last check; a job costs about 185 + 110 x N sats).
- [ ] **Devices.** Physical multi-device testing is **pending** in EVIDENCE.md. Evidence so far is two headless browsers on one machine plus public runs driven by headless browsers. For a physical phone shot, a phone plus a laptop browser is the minimum; say on screen which devices are real, and do not describe the run as a physical multi-device test unless one was done.
- [ ] **Phone.** Phone on the same network as the server, or on the public URL. Mobile data is fine for the public URL. The owner page warns that localhost is unreachable from a phone; set the public base URL first.
- [ ] **Recorder.** Screen recorder for the laptop at 1080p, phone screen mirroring or a second camera. Close unrelated tabs and notifications.
- [ ] **Explorers.** Pre-open https://signet.tachibtcscan.com and https://sepolia.etherscan.io in tabs. Their pages are client-rendered (EVIDENCE: hashes not in HTML), so check that they render before recording.
- [ ] **Dry run.** Run one full job end to end before recording. Confirm tiles reach 64/64 and payouts show `confirmed`.

## Shot list

| Time | Shot | On-screen action | Narration |
|---|---|---|---|
| 0:00 to 0:15 | Landing page (`landing-desktop.png` layout) | Hold on the SwarmOS landing page. Click **Create swarm**. | "Your agent. A thousand computers." This is an agent that recruits the browsers in the room, runs real compute on them, checks the results, and pays each device. |
| 0:15 to 0:35 | Owner view, prompt | Click the prompt box and type: `1024x1024 aurora, medium detail`. Leave max budget at 10 tSWARM. The page shows the QR card. | "I describe the job in plain language. The budget is capped by the coordinator, at 25 test tokens at most." |
| 0:35 to 0:55 | Phone joins | Scan the QR with the phone. The worker page says **Lend your device to an AI agent** and shows **Start sharing**. Tap **Start sharing**. Do not tap before the narration. | "The phone scans a code, and nothing starts until I press Start sharing. It measures its own speed, then waits for work." |
| 0:55 to 1:20 | ENS subnames issued | On the worker phone, the chip shows **minting on ENS** with the status **issuing**. On the owner view, the IDENTITY chip reads ENS on Sepolia, swarmos.eth, issuing subnames. Open the Sepolia explorer for `swarmos.eth` and show a subname transaction. | "The coordinator issues a subname for this device on Sepolia ENS. It carries the device's own payout address, plus its workload and price records. The coordinator is the issuer, so it is centralized. The device also signs a proof that it controls its payout key, and a returning device re-claims its name without a new mint. The coordinator resolves the records live before it gives any work." |
| 1:20 to 1:45 | Gemini plan | On the owner page, point at the PLAN line: "Gemini (gemini-3.1-flash-lite) · greedy-fastest". Point at each worker's percentage and rationale line. | "Gemini turns my prompt into a render spec and a split across devices. The model output is checked against fixed limits. If the check fails, a deterministic planner takes over and the page says so." |
| 1:45 to 2:10 | Agent arrival and tiles | Point at the orchestrator node and the device nodes. Show the agent log lines ASSIGN and VERIFY. Show the canvas filling tile by tile. | "Each tile goes to one device, once. Each returned tile is spot-checked by recomputing 24 sampled pixels. That check is probabilistic, not proof of computation." |
| 2:10 to 2:25 | Worker failure recovery | Kill one device's browser mid-job (in the e2e harness, `--drop-one`, or by closing one device). Show the agent log lines for the revoked and reassigned tiles, then the job completing. Add an on-screen caption: "Drop happened after about 1 to 2 s; 2 tiles were reassigned." | "I close one device mid-job. The agent reassigns its unfinished tiles to the other device, and the job still finishes with the same image. The dropped device is paid only for the tiles it finished." (EVIDENCE.md "Worker failure recovery": 2 tiles reassigned, dropped worker paid for its 58 accepted tiles.) |
| 2:25 to 2:45 | Completion | The job reaches 64/64 (or the planned tile count). The image is complete. | "The image is complete." |
| 2:45 to 3:15 | Payouts with explorer links | The PAYOUTS panel shows **escrow confirmed**, then each payout moves from **pending** to **confirmed** with a tx link. Click one link to the Tachi Signet explorer. | "Tachi settlement. The job budget is escrowed in a contract. Each device gets one payout, with a unique receipt id. The UI shows confirmed only after the receipt status is verified. Unused budget is refunded when the job is finalized." |
| 3:15 to 3:40 | Honest limits | Show the landing page footer line: "Spot-checks are sampled, not a proof of computation. The coordinator is centralized." | "Two honest limits. The spot-check samples pixels, so it is a probabilistic check, not a proof that the work was done. And one coordinator runs the job, so this is centralized. The test keys are test assets only. See SECURITY.md." |
| 3:40 to 3:50 | Close | Return to the landing page. | "Your agent. A thousand computers." |

## Clips to avoid

- Do not show a payout as confirmed unless the explorer page or the receipt status is on screen.
- Do not show the Tachi key or any `.env` value.
- Do not say a device is a physical phone unless it is one. Do not say "a thousand computers" were used. Evidence is two browsers.
- Do not claim the public URL runs HEAD unless `/api/version` shows the commit you are describing.

## Evidence the video can cite

- Compute, two browsers: 64/64 tiles, byte-identical image (EVIDENCE: Milestone D).
- ENS subnames issued per browser with each browser's own payout address; both resolved eligible (EVIDENCE: Milestone D).
- Two Tachi payouts with verified receipts; fresh recipient balances match the paid amounts (EVIDENCE: Milestone D).
- Public paid run on the Railway URL: 64/64 tiles, two ENS-issued subnames, two confirmed payouts (EVIDENCE: "Public deployment with ENS + Tachi").
- Worker failure recovery: one browser killed mid-job, job completed with identical image, 2 tiles reassigned (EVIDENCE: "Worker failure recovery").
- Key-ownership proof and returning-worker re-claim on the public deployment: two consecutive paid runs, 16/16 and 64/64 tiles, names re-claimed with fresh proofs (EVIDENCE: "Key-ownership proof + returning-worker ENS re-claim").
- Live Gemini call, injection text did not change the budget (EVIDENCE: Runtime planner).
