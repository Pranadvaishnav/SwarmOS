# SwarmOS demo script (V3, about 3 to 4 minutes)

Status: **script only. No video has been recorded.** Re-check every screen and number against the live system on the day of recording. Facts are cited to docs/EVIDENCE.md.

Tagline: **Your agent. A thousand computers.**

Framing line for the whole video: SwarmOS is not a native AirDrop integration. It is an AirDrop-inspired, consent-first flow on the website. Only devices that opted in and have the page open can be invited.

## Pre-recording checklist

- [ ] **Revision.** Open `https://swarmos-production.up.railway.app/api/version` and note the commit. **V3 is not deployed publicly yet** (EVIDENCE.md, "V3 integration"). The public site runs a V2 revision. Either wait for the architect's V3 deploy and confirm the commit, or record on a local V3 server and say on screen that it is a local run.
- [ ] **Infra.** `/api/infra` shows ENS and settlement enabled, planner `llm` with `gemini-3.1-flash-lite`, and escrow capacity above the job budget. If any is disabled with a reason, do not record the payout section.
- [ ] **Keys.** `.env` stays off screen. No key values in any window. Funder and coordinator hold enough test sats for a job (a job costs about 185 + 110 x N sats; EVIDENCE: coordinator 198,352 sats at last check).
- [ ] **Devices.** Say on screen which devices are real. A phone, or a second browser profile if no phone is available. The V3 workload runs were on headless browsers. A physical V3 multi-device run is **not** recorded in EVIDENCE.md.
- [ ] **Device state.** The phone is fresh: no old session. Open the page once to confirm it loads. Keep the screen on and the tab in the foreground. Background tabs can be throttled.
- [ ] **Image.** A small RGBA-decodable image (at most 1024 px per side) ready on the laptop. The owner UI decodes it in the browser.
- [ ] **Wall time.** Public wall time for 64 tiles at 512² was 27 to 83 seconds across V2 runs. Plan the take around that, or cut the tile shot.
- [ ] **Recorder.** Screen recorder for the laptop at 1080p. Phone screen mirroring or a second camera. Close unrelated tabs and notifications.
- [ ] **Explorers.** Pre-open https://signet.tachibtcscan.com and https://sepolia.etherscan.io. Their transaction pages are client-rendered (EVIDENCE: hashes are not in the HTML), so confirm they render before recording.
- [ ] **Dry run.** Run one full image-filter job end to end before recording. Confirm the tile count completes and the payouts and refund are confirmed.

## Shot list

| Time | Shot | On-screen action | Narration |
|---|---|---|---|
| 0:00 to 0:20 | Hyperspace landing | Hold on the landing page while the hyperspace animation runs. Pause on **Offer computing power**. | "Your agent. A network of computers." SwarmOS lets an AI agent find, invite and pay devices that opted in. It is not a native AirDrop integration. There is no Bluetooth or proximity detection. Only devices with this page open can be invited. |
| 0:20 to 0:45 | Device opts in, with workload consent (phone) | Tap **Offer computing power**. Optionally type a device name. Tick the workloads this device may run (the consent list shows each one in plain words). Tap **Make me available**. | "The device opts in on the website and chooses what it runs. Image filtering means it receives parts of someone else's image, so it is a separate tick. Nothing runs until a request is accepted. A test wallet is created in this browser, and its key does not leave it." |
| 0:45 to 1:10 | Owner uploads an image and asks in plain language (laptop) | Attach an image under **Attach data**. Tick the consent box: the data is sent to other people's devices that consented. Type a plain request, for example "blur this photo a little". Submit. | "I describe the task in plain language and attach my own image. The image is held in server memory for 30 minutes, and I have to agree that other devices will see parts of it while the job runs." |
| 1:10 to 1:30 | Gemini picks the image filter | Show the plan line: the workload `image-filter-v1`, the blur radius and the split. Show the candidate devices: only devices whose consent includes this workload are listed. | "Gemini chooses one of the supported workloads and its parameters, and the result is checked against fixed limits. If the model refused, a refusal would stand only if the deterministic classifier also found nothing to run. The agent offers the job only to devices that consented to image filtering." |
| 1:30 to 1:50 | Invitation popup and Accept (phone) | The request sheet appears: the workload, the units, the compute estimate, "Estimated reward ≈ [the estimate on screen] tSWARM (paid only for verified work)", and "Expires in 20s". Tap **Accept**. The screen shows **The agent is entering your device**. | "The phone gets a request, not a job. The reward is an estimate, and it is paid only for verified work. There are 20 seconds to decide. Accepting authorizes this one job. The coordinator checks the device's ENS identity again before it joins. Acceptance does not pay anything." |
| 1:50 to 2:15 | Swarmlets and tiles (laptop) | Show the Swarmlets: small robots that carry work out along a link when a unit is assigned and carry the result back when it is verified; an amber Swarmlet appears only on a confirmed payment. Show the canvas or image filling unit by unit. Caption: "Wall time is network-bound on the public site." | "Each unit goes to one device, once. Each returned unit is checked by recomputing sampled pixels. That check is probabilistic, not proof of computation. Each device receives only its tile and a halo of the image, not the whole image." |
| 2:15 to 2:30 | Result and download | The job reaches complete. Show the output view. Use **download** to save the PNG. | "The output is complete. The download is the filtered image, and the same job can be checked against a local render." |
| 2:30 to 3:05 | Job summary (laptop) | Show **Job complete**: tiles verified, wall time, device compute (labelled self-reported), spent. Show the phase timings (plan, recruit, ENS verify, escrow, compute, verify, settle). Show the per-device contributions. Show **Paid to workers** as separate transfers with links, then **Refund to you (one separate transfer)** with its own link. | "The summary shows measured phases and each device's verified units. Device compute time is what the device reported, and it is labelled that way. Payouts go to each device's ENS-snapshotted address. The unused escrow comes back as a separate transfer, not merged into the payouts. Each payment shows confirmed only after its receipt status is verified." |
| 3:05 to 3:30 | Honest limits | Show the SECURITY.md limitations list, or the footer. | "Four honest limits. The checks sample pixels and entries, so they are probabilistic, not a proof that the work was done. Devices see the parts of the image they process. The coordinator is centralized: it schedules, checks, holds the payout key and issues the names. And the local runs are not a physical multi-device test, and the public site is slower." |
| 3:30 to 3:40 | Close | Return to the landing page. | "Your agent. A thousand computers." |

**Optional 15-second cut (matrix multiplication).** Insert after the Swarmlets shot if time allows. Show a matrix-multiply job (`matmul-v1`): 96 × 96 by 96 × 96 in the local evidence, 4 of 4 units. Narration: "A second workload uses the same flow. The check recomputes sampled entries of the product, and the result is exact integer arithmetic." Do not show it as a public run.

**Fallback (one line, optional).** If a device cannot be invited through the flow, the owner can use **Invite a device directly** to show a QR code or link. Say it is the direct path, not the default.

## Clips to avoid

- Do not show a payout as confirmed unless its receipt status is on screen or the explorer page shows it.
- Do not show a key, `.env` value, or a session token.
- Do not say a device is a physical phone unless it is one. Do not say "a thousand computers" were used. The evidence is headless browsers on one machine, plus earlier public runs.
- Do not show the uploaded image to anyone who has not consented to it in the video.
- Do not say the app is an AirDrop integration. Do not show Bluetooth, proximity, or OS notifications.
- Do not claim the public URL runs V3 unless `/api/version` shows the V3 commit you describe.

## Evidence the video can cite

- Local V3 image-filter run (live ENS, Tachi and Gemini): owner upload with consent, Gemini chose `image-filter-v1` (blur r=2), two devices recruited, 20/20 tiles, output byte-identical to the reference. Payouts https://signet.tachibtcscan.com/tx/c5130ee699c8758fc96c6048c84686091c03f76a3587d8e3a4218be02de7d7ba and https://signet.tachibtcscan.com/tx/de47b725f1a728eb25afbacdc2b23354900441f20781304115afeac0e208962f; refund https://signet.tachibtcscan.com/tx/6b9b20208cf1353bf2d73d537eceb1e5dde594c205275331ad3bbcd86598d12c (EVIDENCE: "V3 integration").
- Consent change updates only the workloads record, and the job then completes and pays: https://sepolia.etherscan.io/tx/0x40ee7db30aa80b314f92d07bda84fd38217b39a33cdf25d72364d464bb0890db (EVIDENCE: "V3 integration").
- Local matmul-v1 and Monte Carlo runs, both paid with receipt status 1 (EVIDENCE: "V3 integration").
- Earlier public recruitment run on V2: two fresh browsers, invited by Gemini, accepted, 64/64 tiles, identical image (EVIDENCE: "AirDrop-style recruitment — LIVE VERIFIED on the PUBLIC deployment").
- Worker failure recovery: one browser killed mid-job, job completed with identical image, 2 tiles reassigned (EVIDENCE: "Worker failure recovery").
- Live Gemini call; injection text did not change the budget (EVIDENCE: "Runtime planner (live)").
