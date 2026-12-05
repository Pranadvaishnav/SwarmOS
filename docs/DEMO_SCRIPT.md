# SwarmOS demo script (3 to 4 minutes)

Status: **script only. No video has been recorded.** Re-check every screen and number against the live system on the day of recording. Facts are cited to docs/EVIDENCE.md.

Tagline: **Your agent. A thousand computers.**

Framing line for the whole video: SwarmOS is not a native AirDrop integration. It is an AirDrop-inspired, consent-first flow on the website. Only devices that opted in and have the page open can be invited.

## Pre-recording checklist

- [ ] **Revision.** Open `https://swarmos-production.up.railway.app/api/version` and note the commit. The last recorded public revision with recruitment is `77ae2af3bdc7e0c20964882636120ebb07d826ba` (EVIDENCE.md "AirDrop-style recruitment — LIVE VERIFIED on the PUBLIC deployment"). If HEAD has moved, redeploy first or say on screen which revision runs.
- [ ] **Infra.** `/api/infra` shows ENS and settlement enabled, planner `llm` with `gemini-3.1-flash-lite`, and escrow capacity above the job budget. If any is disabled with a reason, do not record the payout section.
- [ ] **Keys.** `.env` stays off screen. No key values in any window. Funder and coordinator hold enough test sats for a job (a job costs about 185 + 110 x N sats; EVIDENCE: coordinator 198,352 sats at last check).
- [ ] **Provider device.** A phone (or a second browser profile if no phone is available) on the public URL. Say on screen which devices are real. Physical multi-device runs are **pending** in EVIDENCE.md; the public recruitment run used two headless browsers.
- [ ] **Owner device.** A laptop on the public URL, same room not required (the owner creates the job; devices are discovered).
- [ ] **Provider state.** Phone is fresh: no old session. Open the page once before recording to confirm it loads. Keep the phone's screen on and the tab in the foreground. Background tabs can be throttled.
- [ ] **Wall time.** Public wall time for 64 tiles at 512² was 27 to 83 seconds across runs. Plan the take length around that, or cut the tile shot.
- [ ] **Recorder.** Screen recorder for the laptop at 1080p. Phone screen mirroring or a second camera. Close unrelated tabs and notifications.
- [ ] **Explorers.** Pre-open https://signet.tachibtcscan.com and https://sepolia.etherscan.io. Their transaction pages are client-rendered (EVIDENCE: hashes are not in the HTML), so confirm they render before recording.
- [ ] **Dry run.** Run one full recruitment job end to end before recording. Confirm 64/64 tiles and confirmed payouts.

## Shot list

| Time | Shot | On-screen action | Narration |
|---|---|---|---|
| 0:00 to 0:15 | Landing page | Hold on the landing page. Pause on **Offer computing power**. | "Your agent. A thousand computers." SwarmOS lets an AI agent find, invite and pay devices that opted in. It is not a native AirDrop integration. There is no Bluetooth or proximity detection. Only devices with this page open can be invited. |
| 0:15 to 0:35 | Provider opts in (phone) | Tap **Offer computing power**. Optionally type a device name. Tap **Make me available**. The screen shows the waiting state: **Available for agent requests**, with the device's ENS identity and "Status from the coordinator: idle". | "The device opts in on the website. Before it starts, it reads what it allows: only the built-in Mandelbrot workload runs, in a Web Worker. A test wallet is created in this browser, and its key does not leave it. Nothing runs until a request is accepted." |
| 0:35 to 0:55 | Owner asks for work (laptop) | Type the task: `1024x1024 aurora, medium detail`. Leave max budget at 10 tSWARM. Tap **Run job**. | "I describe the task in plain language. The coordinator caps the budget." |
| 0:55 to 1:15 | Agent discovers and selects | On the owner page, the RECRUITMENT panel shows the counts: DISCOVERED, SELECTED, INVITED, ACCEPTED, DECLINED, EXPIRED, RECRUITED. Point at the PLAN line: "Gemini (gemini-3.1-flash-lite) · greedy-fastest" and the per-device rationale. | "The agent first filters devices deterministically: idle, ENS-eligible, able to run this workload, and priced within budget. Then Gemini chooses the split among those candidates. The model's output is checked against fixed limits." |
| 1:15 to 1:35 | Invitation (phone) | The request sheet appears: the agent name, workload, tiles, compute estimate, "Estimated reward ≈ [the estimate shown on screen] tSWARM (paid only for verified work)", and "Expires in 20s". Hold on the sheet for a moment. | "The phone gets a request, not a job. It says what would run and what the estimate is. The reward is an estimate, and it is paid only for verified work. There are 20 seconds to decide." |
| 1:35 to 1:45 | Accept (phone) | Tap **Accept**. The screen shows **The agent is entering your device**. | "Accepting authorizes this one job. The coordinator checks the device's ENS identity again before it joins. Acceptance does not pay anything." |
| 1:45 to 2:10 | Tiles and verification (laptop) | The RECRUITMENT panel moves to ACCEPTED and RECRUITED. Point at the orchestrator node and the device node. Show the agent log ASSIGN and VERIFY lines. Show the canvas filling tile by tile. Caption: "Wall time is network-bound on the public site." | "Each tile goes to one device, once. Each returned tile is spot-checked by recomputing 24 sampled pixels. That check is probabilistic, not proof of computation." |
| 2:10 to 2:25 | Worker failure (optional, recorded) | Kill one device's browser mid-job (in the e2e harness, `--drop-one`). Show the reassignment in the agent log. Caption: "The drop happened after about 1 to 2 s; 2 tiles were reassigned." | "If a device drops mid-job, the agent reassigns its unfinished tiles to the other device. The dropped device is paid only for the tiles it finished." (EVIDENCE.md "Worker failure recovery".) |
| 2:25 to 2:45 | Completion | The job reaches 64/64. Show the finished image. | "The image is complete, and it matches a local full render." |
| 2:45 to 3:15 | Payouts with explorer links | The PAYOUTS panel shows the escrow confirmed, then each payout move from pending to CONFIRMED with a tx link. Open one link on the Tachi Signet explorer. | "Tachi settles the money. The budget is escrowed in a contract. Each device gets one payout with a unique receipt id. The UI shows confirmed only after the receipt status is verified. Unused budget is refunded on finalize." |
| 3:15 to 3:35 | Honest limits | Show the landing footer or the SECURITY.md limits list. | "Four honest limits. The spot-check samples pixels, so it is probabilistic, not a proof that the work was done. The coordinator is centralized and issues the names. Devices can stop sharing, but there is no explicit leave-job action. And the public site is slower than a local run." |
| 3:35 to 3:45 | Close | Return to the landing page. | "Your agent. A thousand computers." |

**Fallback (one line, optional).** If a device cannot be invited through the flow, the owner can use **Invite a device directly** to show a QR code or link. Say it is the direct path, not the default.

## Clips to avoid

- Do not show a payout as confirmed unless its receipt status is on screen or the explorer page shows it.
- Do not show a key, `.env` value, or a session token.
- Do not say a device is a physical phone unless it is one. Do not say "a thousand computers" were used. The evidence is two browsers plus public runs.
- Do not say the app is an AirDrop integration. Do not show Bluetooth, proximity, or OS notifications.
- Do not claim the public URL runs HEAD unless `/api/version` shows the commit you describe.

## Evidence the video can cite

- Public AirDrop-style recruitment: two fresh browsers opened the public site, opted in, were invited by Gemini, accepted, and were recruited. Discovered 2, selected 2, invited 2, accepted 2, recruited 2. 64/64 tiles, identical image (EVIDENCE: "AirDrop-style recruitment — LIVE VERIFIED on the PUBLIC deployment").
- Recruitment payouts on Tachi Signet, status 1: https://signet.tachibtcscan.com/tx/fb6688169cb6fe853a72ec688cf1e64753a0576b4925a9c14ff6ab832eb4d81a and https://signet.tachibtcscan.com/tx/cca4fae1b5e26f41407ce492ec6877679275499d6b046b5e05ee6334336017e7
- Public QR path paid run: 64/64 tiles, two ENS-issued subnames, two confirmed payouts (EVIDENCE: "Public deployment with ENS + Tachi").
- Worker failure recovery: one browser killed mid-job, job completed with identical image, 2 tiles reassigned (EVIDENCE: "Worker failure recovery").
- Key-ownership proof and returning-worker re-claim on the public deployment (EVIDENCE: "Key-ownership proof + returning-worker ENS re-claim").
- Live Gemini call; injection text did not change the budget (EVIDENCE: "Runtime planner (live)").
