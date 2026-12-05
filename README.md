# SwarmOS

**Your agent. A thousand computers.**

**Live demo:** https://swarmos-production.up.railway.app (exact deployed commit: `GET /api/version` on that URL)

**Source:** https://github.com/Pranadvaishnav/SwarmOS

SwarmOS enables AI agents to independently discover, recruit and compensate computing devices through a consent-driven, AirDrop-inspired interaction. Devices opt in on the website, an owner gives the agent a task, and the agent invites only the devices that are available and eligible. Each invited device shows a request and waits for Accept or Decline. Accepted devices run real Mandelbrot tiles in their Web Workers, the coordinator spot-checks every tile (probabilistic, not proof of computation), and each device is paid in a test ERC-20 (tSWARM) on Tachi (Bitcoin Signet).

**What this is not.** This is not a native Apple AirDrop integration. There is no Bluetooth or proximity detection and no OS-level notifications. Only devices that opted in on the website, and that are connected to it, can be invited. "AirDrop-inspired" describes the accept-before-anything-runs interaction, nothing more.

Testnet prototype. Test tokens only. See [SECURITY.md](SECURITY.md) for the threat model and limitations, and [docs/SUBMISSION.md](docs/SUBMISSION.md) for the submission checklist.

## How it works

1. **A device opts in.** On the website, the device taps **Offer computing power**, optionally names itself, and taps **Make me available**. A wallet for test tokens is created in that browser, and its key stays there. While the tab is open, the device is listed as available.
2. **An owner gives the agent a task** (for example, a render of a fractal view). The coordinator sets the budget, capped at 25 test tokens (5 on the public deployment).
3. **The agent selects.** A deterministic filter keeps only devices that are idle, have an ENS identity that passes the eligibility check, support `mandelbrot-v1`, and have a price the budget can cover. One Gemini call (`gemini-3.1-flash-lite`, validated against zod and `LIMITS`) then chooses the split across those candidates. If validation fails, a deterministic planner takes over and is labelled as such.
4. **Invitations.** Each selected device gets a request popup on its screen. It shows the workload, tile count, compute estimate, an estimated reward (labelled as an estimate, paid only for verified work), and a 20-second expiry. The device taps **Accept** or **Decline**.
5. **Accepted devices join automatically.** On accept, the server re-resolves the device's ENS name without cache and checks that the payout address still matches the proven key. The device then joins the job as a worker, and the screen shows "agent is entering your device". Acceptance authorizes that one job only.
6. **Tiles run** in Web Workers. The coordinator assigns single-use tile assignments and rejects stale, duplicate, or wrong-worker results. A device that drops has its unfinished tiles reassigned.
7. **Spot-check.** The coordinator recomputes 24 sampled pixels per tile. This is probabilistic coordinator-side verification, **not** proof of computation.
8. **Payout.** Accepted work is priced with the device's ENS price and paid in tSWARM on Tachi Signet, one payout per (job, worker). The receipt id is unique on-chain. The UI shows `confirmed` only after the receipt status is verified. Acceptance itself pays nothing.

**QR as fallback.** The owner can still invite a device directly with a QR code or link (under "Invite a device directly"). The invitation flow above is the default path. The direct path skips the discovery step and uses the same ENS checks and payouts.

## Two layers: presence and identity

- **Presence (ephemeral).** Whether a device is online and available is a Socket.IO connection. It lives in memory, expires on disconnect or after 30 seconds without a heartbeat, and is removed at once if the device stops being available. Presence is not stored and is not an identity.
- **Identity (persistent).** The coordinator issues an ENS subname on Sepolia for each device. That name is the device's identity: its capabilities (workload, price), and its payout address. It is re-claimed, not re-minted, on return.
- **Economic relationship.** Tachi carries the money. Escrow, per-device payouts and refunds happen on Tachi Signet, and only after verified work.

## Architecture

```mermaid
flowchart LR
  Owner[Owner browser<br/>React UI] -- Socket.IO --> Server
  Provider[Provider browser<br/>opted in, Web Worker] -- Socket.IO presence --> Server
  Provider -- accept / tiles --> Server
  subgraph Server[Coordinator - Express + Socket.IO]
    Reg[Provider registry<br/>in memory, presence only]
    Filt[Deterministic filter]
    Planner[Planner<br/>Gemini / Anthropic / deterministic]
    Sched[Scheduler<br/>single-use assignments, spot-check]
    Ident[Identity<br/>ENS resolve + issue]
    Settle[Settlement<br/>journal + payouts]
  end
  Reg --> Filt --> Planner --> Sched
  Ident --> Filt
  Sched --> Settle
  Ident -- resolve / issue --> ENS[(ENS - Sepolia)]
  Settle -- escrow / payout --> Tachi[(tSWARM on Tachi Signet)]
```

## ENS integration

**Why ENS.** A device's ENS name is its identity and its payment route. Eligibility and the payout address are read from ENS, never from what the client claims. A claimed `payoutAddress` is ignored when a name is given.

**Which records** (`packages/ens/src/constants.ts`, written by `packages/ens/src/index.ts`):

| Record | Standard | Used for |
|---|---|---|
| `addr` at coin type `0xD4434849` | ENSIP-11 (Tachi chain id `0x54434849`) | Payout address; snapshotted at the device's first accepted tile |
| `agent-context` | ENSIP-26 | Agent context |
| `agent-endpoint[web]` | ENSIP-26 | Endpoint. The orchestrator record points at the public URL |
| `swarmos.workloads` | custom | Comma list. Must include `mandelbrot-v1` to be recruited |
| `swarmos.price` | custom | Integer price in tSWARM base units, used for the estimate and the payment |
| `swarmos.role` | custom | Role label (worker or orchestrator) |

**How resolution drives eligibility and payout.** `resolve()` reads the records and returns an eligibility verdict. A device is eligible only if it advertises `mandelbrot-v1`, has an integer price, and has a payout address. Failures return an ineligible identity with a reason and never throw into the scheduler. The same check runs at selection (before an invitation is sent) and again on accept (with the cache bypassed). The recipient and price are taken at the device's first accepted tile and recorded with the payment. Later record changes or reconnects do not redirect it.

**Key-ownership proof and re-claim.** Before a name is issued, the device signs a BIP-340 Schnorr message over a single-use nonce, the room or provider, and its payout address. The server checks that the proof key maps to that address. A claimed name must resolve to the proven address. A returning device re-claims its name with a fresh proof and no new mint. Verified on the public deployment (see Live evidence).

**Verification.** Anyone can check a name independently:

```bash
cd packages/ens
npx tsx scripts/resolve.ts <name>.swarmos.eth      # prints live records and eligibility
```

**Names are issued at runtime.** No device identity is hardcoded. The coordinator writes a subname when a device first joins. The only fixed names are the parent `swarmos.eth` and the orchestrator subname.

**ENSv2 features actually used:**
- ENSv2 on Sepolia. The parent is registered with the ENSv2 registrar (`register-parent.ts`, commit-reveal). The PermissionedResolver is at `0x6a84EaFf33f39bC98DC931F54B9fe043659F40Aa` (`deployments/ens-sepolia.json`).
- Device subnames are written as records on the parent's PermissionedResolver, one multicall per name (`seed.ts`, `issue.ts`).
- Scoped permission: `packages/ens/scripts/permission-demo.ts` granted an operator `ROLE_SET_TEXT` on the `swarmos.workloads` key, blanked and restored it (eligibility flipped false, then true), and simulated a rejected `setAddress` (`deployments/ens-permission-demo.json`).
- **Caveat:** the grant is resolver-wide per key, not per subname. An operator with it could blank that record on a sibling device. Per-device isolation would need one resolver per device.

**Links.** Successful transactions:
- Orchestrator seed: https://sepolia.etherscan.io/tx/0x9e15d13ad7fed540ae3c2b19bf7f7f80c496fd367f4fa26d05584a0c352151af
- Orchestrator endpoint record: https://sepolia.etherscan.io/tx/0x74c9a56aec9efc530173b1d16df795e80e7cc57b4eecb05adfc25cf6b22d4f5a
- Device subname issuance (public run): https://sepolia.etherscan.io/tx/0x0744256e01b2791be959bb8a9ce9a7819ef05e1b894b45d0c1219d2eefd313da and https://sepolia.etherscan.io/tx/0x62db4b380b60be1e690780de32720309561574e1123ae5e13fa48ffd45e40733
- Device subname issuance (proof run): https://sepolia.etherscan.io/tx/0xe12316a818f12abb7dee49e9ba5c67e9758d77fe29bf560c4c96d2ba6883ada3

**ENS limitations.** The coordinator is the centralized issuer, and it pays issuance gas. A key proof shows control of a key, not who operates the device. The scoped grant is resolver-wide per key. The `setAddress` rejection is an `eth_call` simulation, not a broadcast. Fresh names can briefly read without records, so the server retries resolution. A late-joining device's snapshot can be a stale read (REPORT.md P11, accepted trade-off).

## Tachi integration

**Where Tachi is used.** Tachi Signet (chain id `0x54434849`) is the payment rail. Test ERC-20 tSWARM moves through `SwarmSettlement` (`contracts/SwarmSettlement.sol`). The SDK is `@tachibtc/tachi-sdk-ts` (`packages/tachi`).

**Contracts** (`deployments/tachi-signet.json`):

| Item | Value |
|---|---|
| tSWARM token (`SwarmToken.sol`) | `0x662F52CBE54591bd10a13C5d54E9c27B9EA3a260` |
| SwarmSettlement | `0xdbe963B6CE4f8573184c022CB5AC96A39b110404` |
| Owner and coordinator (SDK-derived EVM address) | `0x12973f478f0c0fd8d098168199b96abe4b4c1a61` |
| Funder (SDK-derived EVM address) | `0x7e6b43280598f78157599adb90307761043b4be1` |

The Tachi explorer documents transaction pages, not address pages, so the links below are transactions.

**Successful transactions:**
- Deploy tSWARM: https://signet.tachibtcscan.com/tx/08f80cf3a237c8022748edfc3ca7e67e48502c7a25ca32f5648770fe4721d336
- Deploy SwarmSettlement: https://signet.tachibtcscan.com/tx/b67e5861069c8079a08c3921d482a891d3a53437a1965efb5484c74851c02cd4
- Set coordinator: https://signet.tachibtcscan.com/tx/03b0dedbb766335463e790919657b0e3df3f78fe22989e83d147156892c94657
- Mint to funder: https://signet.tachibtcscan.com/tx/61f25cd9c1cb2c10775bcc7555ca22afdae37161146fb224babe298c4e5b9623
- Funder approve: https://signet.tachibtcscan.com/tx/2a3ad2531a2e68e815012c579f06e0a2b9d5cda02c75d18fd928a37467374714
- Escrow allowance re-set to 500 tSWARM (bounded): https://signet.tachibtcscan.com/tx/d124fc8daa60ff8694926cbfc7cbf10b24ba37e8916d2f67a9c46bd151343760
- Smoke escrow (openJob, 100 tSWARM): https://signet.tachibtcscan.com/tx/6c3e88afe19579503ca561ce4577e6d6f6585ef08b67f545f886be9bd3b51e48
- Smoke payout (25 tSWARM): https://signet.tachibtcscan.com/tx/94eeb41354ce24b21bd9d4d9212aaedede6ea1851a3c3d9e06ba202570c376c3
- Smoke refund (finalize): https://signet.tachibtcscan.com/tx/a661bb7722308c952ff873f9484f81e10774515db56cfb1257e3631873b6bf5b
- Recruitment run payouts (public deployment): https://signet.tachibtcscan.com/tx/fb6688169cb6fe853a72ec688cf1e64753a0576b4925a9c14ff6ab832eb4d81a and https://signet.tachibtcscan.com/tx/cca4fae1b5e26f41407ce492ec6877679275499d6b046b5e05ee6334336017e7
- Public paid run payouts (QR path): https://signet.tachibtcscan.com/tx/1b666f273110cb21f97410ad4a909515bc84fa29d7db4cb9428c5668ad07003d and https://signet.tachibtcscan.com/tx/3f3030f73d8a4520d1b84074badd7ad4f88760a0d745196bd673d0e028555bd0
- Key-proof run payouts: https://signet.tachibtcscan.com/tx/8b30e7894a5536becfa873043b788bcbaee1f7b8e283e707634a60d8a877593b, https://signet.tachibtcscan.com/tx/f8edbedd15114079b8b7d068ad82b8d7381c3e4fdd5001451a7b0d30a879fa8b, https://signet.tachibtcscan.com/tx/808c0ebee4985d38aefeb572fbf39a9a2360e6eb385dec9907d6c745d3293e7b, and https://signet.tachibtcscan.com/tx/1c67a9b5c6f8eb5fe9789308c1602dabf0bd5fe2205af01c34b2c1716eda7e9a
- Worker-failure run payouts: https://signet.tachibtcscan.com/tx/841598436499fb89d1d6f42ffcf5ae4a45c17cd640d64032b2e2c23770448460 (dropped worker) and https://signet.tachibtcscan.com/tx/f048bb15c4408506c5393f48cde978cd58a41a794756aeac9edbcfc5f45a23bc (survivor)
- Milestone D payouts: https://signet.tachibtcscan.com/tx/361c80c9ac373abf137a786f40989338354c378e1e8d0d002069d7bd03c45b83 and https://signet.tachibtcscan.com/tx/cc1bf4773ddddf5d3f58721ec105a93b2a7a69a09171c679f2169d44154eb78f

**Reverted transaction (for the record):** a real duplicate payout reverted on-chain with `receipt used` (status 0): https://signet.tachibtcscan.com/tx/fd8331bf0aa1f1385c87a1d851cbc86835df51df73f2a53d7766b9f7fe5c7d47

**Contract rules.** `openJob` pulls the budget into escrow. `payout` is coordinator-only, requires a fresh `receiptId`, enforces `spent + amount <= budget`, and rejects a zero recipient or amount. `finalizeJob` refunds the remainder to the funder. Cost is measured per job at about 185 + 110 x N sats for N payouts (openJob 135, payout 110, finalize 50). Gas is paid in sats from VTXOs. Faucet BTC was boarded as VTXOs.

**What the agent does on its own.** Within the budget and the limits above, the agent:
- discovers the devices that are available and filters them deterministically;
- plans the job (one LLM call, validated) and chooses the split across those devices;
- invites only selected devices, and joins only the ones that accept;
- replans when the device set changes meaningfully (debounced and capped; it never changes the spec, budget, or recipients);
- spot-checks every tile (probabilistic, not proof of computation) and accepts or rejects it;
- opens escrow, initiates each payout to the ENS-snapshotted recipient, and finalizes the job for the refund.

**What is off-chain.** The coordinator, the provider registry and presence, the invitation flow, all compute (Mandelbrot tiles in browsers), the spot-checks, the identity records on ENS Sepolia, the Gemini planner call, and the settlement journal are off-chain. On Tachi, only escrow, payouts and the refund happen.

**Key custody.**
- Coordinator Tachi key: server-side environment variable only (`TACHI_COORDINATOR_PRIVATE_KEY`). It signs payouts.
- ENS issuer key: server-side environment variable only (`SEPOLIA_DEPLOYER_PRIVATE_KEY`). It writes records.
- Funder key: local scripts only (`TACHI_DEMO_FUNDER_PRIVATE_KEY` for deploy, approve, smoke). The server does not read it.
- Device keys: generated in each browser and kept in `localStorage`. Test assets only. Not secure key storage.

**Spending controls.**
- The funder's approval to the settlement contract is bounded: 200 tSWARM at deploy, re-set to 500 tSWARM later.
- An escrow capacity guard fails a job before compute if the allowance or balance, minus in-flight escrow, cannot cover it. Capacity is shown in `/api/infra`.
- Public per-job budget cap: 5 tSWARM. The protocol maximum is 25.
- Job limits: 5 jobs per 10 minutes per room and 30 per hour globally. Name issuance: 8 per room and 60 per hour globally.
- Recruitment: one recruitment per job, at most 2 rounds, at most 8 invitations per round. Each provider holds one pending invitation and is invited at most 6 times per minute.
- Acceptance pays nothing. One payout per (job, worker), enforced by a unique `receiptId` on-chain and by the journal before each send.

**Trusted services.** The coordinator operator, Railway (hosting), the Gemini API (planner), public RPCs (Sepolia `ethereum-sepolia-rpc.publicnode.com`, Signet `rpc-signet.tachibtc.com`), and `mempool.space` (signet API, used only by the board script).

**Tachi limitations.** Testnet only. The contract is a generic escrow and payout contract and does not use Bitcoin-native features. The coordinator can pay any address within the budget. Failed transactions still cost gas and nonce. A paid receipt that was journaled as failed is handled by recovery (REPORT.md P8, fixed; unit-tested, not exercised on-chain).

## Live evidence

Full, dated records are in [docs/EVIDENCE.md](docs/EVIDENCE.md). The public deployment's exact build is reported by `GET /api/version` on the live URL.

**Scale, stated plainly.** Evidence runs used two headless browsers on one machine, driven by the e2e harness, plus public runs driven by headless browsers. A physical multi-device run has not been recorded.

| Area | Status | Evidence |
|---|---|---|
| **AirDrop-style recruitment, public deployment** | **Live-verified.** Two fresh browsers opened the public site (no QR, no room link), opted in, the owner submitted a task, Gemini planned and invited both, both accepted. Discovered 2, selected 2, invited 2, accepted 2, recruited 2. 64/64 tiles, identical image, no tile timeouts | EVIDENCE.md "AirDrop-style recruitment — LIVE VERIFIED on the PUBLIC deployment" |
| Recruitment payouts (public) | **Live-verified:** 0.01818624 tSWARM and 0.01327104 tSWARM, receipts status 1, balances match | Transaction links above |
| Recruitment, local branch run | **Verified locally** with the same flow, Gemini planner and live ENS and Tachi; 64/64 tiles | EVIDENCE.md "AirDrop-style recruitment with Gemini planner" |
| Public deployment with ENS and Tachi enabled | **Live-verified.** `/api/infra` shows ENS and settlement enabled and the Gemini planner | EVIDENCE.md "Public deployment with ENS + Tachi" |
| Key-ownership proof and returning-worker ENS re-claim (public) | **Live-verified.** Two consecutive paid runs: names re-claimed with fresh proofs, one new subname after a valid proof, 16/16 and 64/64 tiles, identical images | EVIDENCE.md "Key-ownership proof + returning-worker ENS re-claim" |
| Public paid run, QR path (2 headless browsers, 512²) | **Live-verified:** 64/64 tiles, identical image, two ENS-issued subnames, two Tachi payouts with status 1 | EVIDENCE.md "Public deployment with ENS + Tachi" |
| Worker failure recovery (`--drop-one`) | **Live-verified.** One browser killed mid-job; the job completed with an identical image and 2 tiles were reassigned. The kill landed after about 1 to 2 s, so reassignment is shown on 2 tiles only | EVIDENCE.md "Worker failure recovery" |
| Milestone D (local server, 2 fresh browsers) | **Live-verified:** ENS-issued subnames with each browser's own payout address, Gemini plan, 64/64 verified tiles, two Tachi payouts checked against receipts and balances | EVIDENCE.md "Milestone D" |
| ENS on Sepolia: parent, orchestrator and device subnames, records, resolution | **Live-verified** | EVIDENCE.md "ENS follow-up"; deployments/ens-sepolia.json |
| ENS scoped-permission demo | **Live txs recorded** (grant, blank, restore). The `setAddress` rejection is an eth_call simulation | deployments/ens-permission-demo.json |
| Tachi Signet: boarding, deploys, smoke (escrow, payout, refund, on-chain duplicate revert) | **Live-verified** | EVIDENCE.md "Tachi (Bitcoin Signet)"; deployments/tachi-signet*.json |
| Runtime planner (Gemini) | **Live-verified:** one live call, `planner: llm`; injection text did not change the budget | EVIDENCE.md "Runtime planner (live)" |
| Compute loop, two headless browser contexts (local) | **Verified:** 64/64 tiles, 1024x1024 image byte-identical to reference | EVIDENCE.md "Milestone A" |
| Security suite | **121 PASS, 0 FAIL, 6 INFO** | tests/security/REPORT.md |
| Recruitment security (R-1, R-2 fixed; R-3 to R-6 informational) | **26/26 live protocol checks; 23 unit tests** | tests/security/REPORT.md "Recruitment"; SECURITY.md |
| Payments and ENS boundary (P1 to P11) | **P1 to P10 fixed (P8 to P10 unit-tested; not exercised on-chain). P11 accepted trade-off** | tests/security/REPORT.md; SECURITY.md |
| Physical multi-device run | **Pending.** Not yet run on real phones | EVIDENCE.md |
| Demo video | **Not recorded.** `docs/DEMO_SCRIPT.md` is a script only | docs/DEMO_SCRIPT.md |

**Recruitment timing.** Public wall time for 64 tiles at 512² was 27 to 83 seconds across runs. Locally it was 2 to 4 seconds. The public number is bound by network and host, with a tile cycle of about 1.2 to 1.4 seconds. An early public run hit tile timeouts because a just-recruited device was dispatched before its UI listened. The server now waits up to 5 seconds for a readiness signal before dispatch (fixed in 77ae2af).

## Repository layout

| Path | Purpose |
|---|---|
| `packages/shared` | Wire protocol, zod schemas, `LIMITS`, supported workloads (architect-owned) |
| `packages/compute` | Deterministic `mandelbrot-v1` kernel, tile partition, spot-check, palettes |
| `packages/ens` | ENS resolution, eligibility, and issuance adapter; scripts in `packages/ens/scripts` |
| `packages/tachi` | Tachi SDK adapter, settlement client; scripts in `packages/tachi/scripts` |
| `contracts/` | `SwarmToken.sol` (tSWARM test ERC-20), `SwarmSettlement.sol` (escrow, payouts) |
| `apps/server` | Express + Socket.IO coordinator: registry, recruiter, scheduler, planner, identity, settlement |
| `apps/web` | Vite + React owner and provider UI, Web Worker runtime |
| `deployments/` | Deployment manifests: `ens-sepolia.json`, `ens-permission-demo.json`, `tachi-signet.json`, `tachi-signet-smoke.json` |
| `tests/security` | Adversarial suite (`adversarial.mjs`), payments suite (`payments.mjs`), recruitment suite (`recruit.mjs`), `REPORT.md` |
| `tests/e2e` | Multi-browser end-to-end loop (`loop.mjs`, with `--recruit`, `--drop-one` and `--require-payments`) |
| `docs/` | `DECISIONS.md`, `STATE.md`, `EVIDENCE.md`, `BLOCKERS.md`, `DEMO_SCRIPT.md`, `PARTNERS.md`, `SUBMISSION.md`, research notes |

## Run locally

Requirements: Node 20 or later (the Dockerfile uses Node 22).

```bash
npm install
npm run dev          # starts apps/server and apps/web (root script uses "&")
npm test             # runs every workspace's test script
npm run typecheck    # typechecks every workspace
```

On Windows PowerShell, where the root `&` background syntax may not work, run the two dev servers in separate terminals:

```bash
npm run dev -w apps/server
npm run dev -w apps/web
```

Production-style single service:

```bash
npm run build -w apps/web
npm start -w apps/server
```

Security suite (server on its own port; ENS and settlement disabled):

```bash
node --import tsx tests/security/adversarial.mjs
```

Copy `.env.example` to `.env` and fill in test keys only. Every variable the server or scripts read is named in `.env.example` with a comment. Without an LLM key the deterministic planner is used. With ENS or settlement disabled, the identity or payments section reports disabled with a reason.

## Honest limitations

The full list is in [SECURITY.md](SECURITY.md). The most important points:

- **Not a native AirDrop integration.** No Apple AirDrop, no Bluetooth or proximity detection, no OS notifications. Only opted-in devices with the website open can be invited.
- The coordinator is centralized. It schedules work, spot-checks tiles, holds the settlement key, and issues the ENS subnames.
- Spot-checks (24 pixels per tile) are probabilistic and are **not** proof of computation.
- A key-ownership proof shows control of a key, not who operates the device.
- Self-reported benchmark numbers influence which devices are selected and the planned share, but never the price or the payout (REPORT.md R-3). An ENS-eligible device can claim a high benchmark to win selection and then stall; its tiles time out and are reassigned.
- A recruited device has no explicit "leave job" action. It can stop sharing or disconnect, and the job then stays running until it is cancelled (REPORT.md R-5).
- The provider directory is visible to every owner. It shows only labels, ENS names, payout address, status and benchmark, not IP addresses or session data (REPORT.md R-6).
- Public wall time is network- and host-bound: 27 to 83 seconds for 64 tiles, against 2 to 4 seconds locally.
- The device's test wallet key is stored in browser `localStorage`. Test assets only.
- The ENS scoped permission is resolver-wide per key, not per subname.
- Running jobs are lost on restart.
- Evidence is two headless browsers plus public runs, not a physical multi-device deployment. No demo video has been recorded.
- Testnet only (Tachi Signet, ENS Sepolia). No audit.

## License

MIT. See [LICENSE](LICENSE).
