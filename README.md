# SwarmOS

**Your agent. A network of computers.**

**Live demo:** https://swarmos-production.up.railway.app — V3, deployed commit `1876f21` (check `GET /api/version`). Rollback point: tag `v2-known-good`. Evidence: [docs/EVIDENCE.md](docs/EVIDENCE.md).

**Source:** https://github.com/Pranadvaishnav/SwarmOS

SwarmOS enables AI agents to independently discover, recruit and compensate computing devices through a consent-driven, AirDrop-inspired interaction. Devices opt in on the website and choose which workloads they may run. An owner gives the agent a task, and the agent invites only the devices that are available and eligible for that workload. Each invited device shows a request and waits for Accept or Decline. Accepted devices run one of four audited, predefined workloads in their Web Workers. The coordinator spot-checks the results (probabilistic, not proof of computation), and each device is paid in a test ERC-20 (tSWARM) on Tachi (Bitcoin Signet).

**What the agent does on its own, end to end (live on the public site and on real phones):**
- **Acquires resources:** Gemini reads a plain-language task (render a fractal, filter your uploaded image, multiply matrices, estimate π), picks one audited workload, and plans how much compute it needs.
- **Recruits by consent:** it discovers devices that opted in, filters them by their **ENS workload capabilities** (`swarmos.workloads` on each device's own subname), and sends an AirDrop-style invitation. Nothing runs until the device taps Accept.
- **Computes for real:** accepted devices run the work in Web Workers; every returned unit is spot-checked by recomputation before it counts.
- **Pays through Tachi:** escrow per job on Tachi Signet, one payout per device for verified units only, unused budget refunded as a separate transfer — every receipt checked on-chain.
- **Persistent identity:** each device keeps one ENS name and one wallet across refreshes, jobs, recruitment and QR joins, and can see its own earnings and on-chain balance in **My Wallet**.

**What this is not.** This is not a native Apple AirDrop integration. There is no Bluetooth or proximity detection and no OS-level notifications. Only devices that opted in on the website, and that are connected to it, can be invited. "AirDrop-inspired" describes the accept-before-anything-runs interaction, nothing more.

Testnet prototype. Test tokens only. See [SECURITY.md](SECURITY.md) for the threat model and limitations, and [docs/SUBMISSION.md](docs/SUBMISSION.md) for the submission checklist.

## How it works

1. **A device opts in.** On the website, the device taps **Offer computing power**, optionally names itself, ticks the workloads it allows (at least one), and taps **Make me available**. A wallet for test tokens is created in that browser, and its key stays there. While the tab is open, the device is listed as available. Its workload choice is published to its ENS record `swarmos.workloads`.
2. **An owner gives the agent a task** in plain language. For workloads that take data, the owner can attach an image or two matrices. Uploads need an explicit tick that the data will be sent to other people's devices. The budget is capped at 25 test tokens (5 on the public deployment).
3. **Gemini chooses the workload.** One Gemini call (`gemini-3.1-flash-lite`) picks one supported workload and its parameters, or refuses with a reason. Its output is validated against zod schemas, `LIMITS` and the budget. A refusal stands only if the deterministic classifier also finds no supported workload. Otherwise the deterministic planner plans the job, and the UI says which planner ran.
4. **The agent selects devices per workload.** A deterministic filter keeps only devices that are idle, have an ENS identity that passes the eligibility check, advertise the job's workload in `swarmos.workloads`, and have a price the budget can cover. One Gemini call then chooses the split across those candidates.
5. **Invitations.** Each selected device gets a request popup. It shows the workload, the number of units, a compute estimate, an estimated reward (labelled as an estimate, paid only for verified work), and a 20-second expiry. The device taps **Accept** or **Decline**.
6. **Accepted devices join automatically.** On accept, the server re-resolves the device's ENS name without cache, checks that the payout address still matches the proven key, and checks that the workload is still supported. The device then joins as a worker, and the screen shows "The agent is entering your device". Acceptance authorizes that one job only.
7. **Units run** in a persistent Web Worker pool with a bounded queue. The coordinator issues single-use assignments and rejects stale, duplicate, or wrong-worker results. A device that drops has its unfinished units reassigned.
8. **Spot-check.** The coordinator recomputes sampled outputs for each unit. The method depends on the workload (see [Workloads](#workloads)). This is probabilistic coordinator-side verification, **not** proof of computation.
9. **Payout.** Verified units are priced with the device's ENS price and the workload's operation count, and paid in tSWARM on Tachi Signet, one payout per (job, worker). The receipt id is unique on-chain. The UI shows `confirmed` only after the receipt status is verified. Acceptance itself pays nothing.
10. **Leave or drop.** A device can press **Leave job**. Its verified units stay paid. Units still in flight are revoked and reassigned, and they are not paid.
11. **Summary and refund.** The job summary shows measured phase timings, per-device contributions (verified units, and device compute time labelled as self-reported), payouts, and any unused escrow. The refund is a separate on-chain transfer to the escrow funder, shown apart from the worker payouts.

**QR as fallback.** The owner can still invite a device directly with a QR code or link (under "Invite a device directly"). The invitation flow above is the default path. The direct path skips the discovery step and uses the same ENS checks and payouts.

## Workloads

Four predefined workloads are supported. Each is an audited kernel in `packages/compute`. No user code is ever executed. Unknown workload ids are rejected and are never mapped to another workload (`parseWorkloadSpec` in `packages/shared/src/workloads.ts`).

| Id | What it does | How it is verified | What each device receives |
|---|---|---|---|
| `mandelbrot-v1` | Escape-time Mandelbrot tiles (Uint16 iteration counts) | 24 sampled pixels per tile are recomputed by the coordinator | Tile parameters only (numbers, no personal data) |
| `image-filter-v1` | On an owner's RGBA image (at most 1024 px per side and 1,048,576 pixels): grayscale, Sobel edge, integer Gaussian blur, sharpen, brightness and contrast | 24 sampled pixels per unit are recomputed | The pixels of its tile plus a halo of the owner's image. This is someone else's data, and the device consents to it separately |
| `matmul-v1` | Exact integer product C = A·B (Int32 result). Dimensions up to 256, entries within ±1000 | 24 sampled output entries per unit are recomputed | Its rows of A and all of B. The numbers are seeded or the owner's own |
| `montecarlo-pi-v1` | Estimates π from seeded random points in batches | A batch of at most 2M samples is recomputed exactly. A larger batch is recomputed with probability 2M / batch size. Every batch also passes a plausibility test (hit rate within 8σ of π/4) | The batch index and sample count only |

All verification is sampled or probabilistic. None of it is proof of computation. The image and matmul checks are sampled, and the Monte Carlo check is partial for large batches.

Live runs recorded in [docs/EVIDENCE.md](docs/EVIDENCE.md) (local server, live ENS, Tachi and Gemini): `image-filter-v1` (a recruited job, paid, with refund), `matmul-v1` (96×96 · 96×96, 4 of 4 units), and `montecarlo-pi-v1` (3,000,000 samples in 6 batches). Each is recorded once in EVIDENCE.md. None has a public run yet.

## Two layers: presence and identity

- **Presence (ephemeral).** Whether a device is online and available is a Socket.IO connection. It lives in memory, expires on disconnect or after 30 seconds without a heartbeat, and is removed at once if the device stops being available. Presence is not stored and is not an identity.
- **Identity (persistent).** The coordinator issues an ENS subname on Sepolia for each device. That name is the device's identity: its workloads, its price, and its payout address. It is re-claimed, not re-minted, on return.
- **Economic relationship.** Tachi carries the money. Escrow, per-device payouts and refunds happen on Tachi Signet, and only after verified work.

## Architecture

```mermaid
flowchart LR
  Owner[Owner browser<br/>React UI] -- Socket.IO --> Server
  Owner -- upload, HTTP --> Server
  Provider[Provider browser<br/>opted in, Web Worker] -- Socket.IO presence --> Server
  Provider -- accept / units --> Server
  subgraph Server[Coordinator - Express + Socket.IO]
    Reg[Provider registry<br/>in memory, presence only]
    Filt[Deterministic filter]
    Planner[Planner<br/>Gemini / Anthropic / deterministic]
    Sched[Scheduler<br/>single-use assignments, spot-check]
    Ident[Identity<br/>ENS resolve + issue]
    Settle[Settlement<br/>journal + payouts]
    Up[Uploads<br/>memory only, 30 min]
  end
  Reg --> Filt --> Planner --> Sched
  Ident --> Filt
  Up --> Sched
  Sched --> Settle
  Ident -- resolve / issue --> ENS[(ENS - Sepolia)]
  Settle -- escrow / payout --> Tachi[(tSWARM on Tachi Signet)]
```

## ENS integration

**Why ENS.** A device's ENS name is its identity and its payment route. Eligibility and the payout address are read from ENS, never from what the client claims. A claimed `payoutAddress` is ignored when a name is given.

**Which records** (`packages/ens/src/constants.ts`, written by `packages/ens/src/index.ts`):

| Record | Standard | Used for |
|---|---|---|
| `addr` at coin type `0xD4434849` | ENSIP-11 (Tachi chain id `0x54434849`) | Payout address; snapshotted at the device's first accepted unit |
| `agent-context` | ENSIP-26 | Agent context |
| `agent-endpoint[web]` | ENSIP-26 | Endpoint. The orchestrator record points at the public URL |
| `swarmos.workloads` | custom | Comma list of the workloads this device consents to run. Eligibility is per workload |
| `swarmos.price` | custom | Integer price in tSWARM base units per 10^9 operations, used for the estimate and the payment |
| `swarmos.role` | custom | Role label (worker or orchestrator) |

**Per-workload capability.** A job is offered only to devices whose `swarmos.workloads` includes that job's workload. A consent change for an existing name updates **only** `swarmos.workloads`. The name and the payout address stay the same.

**How resolution drives eligibility and payout.** `resolve()` reads the records and returns an eligibility verdict. A device is eligible for a job only if it has an integer price, has a payout address, and advertises the job's workload. Failures return an ineligible identity with a reason and never throw into the scheduler. The same check runs at selection (before an invitation is sent) and again on accept (with the cache bypassed). The recipient and price are taken at the device's first accepted unit and recorded with the payment. Later record changes or reconnects do not redirect it.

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
- `swarmos.workloads` consent update, V3 (name and payout unchanged): https://sepolia.etherscan.io/tx/0x40ee7db30aa80b314f92d07bda84fd38217b39a33cdf25d72364d464bb0890db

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
- V3 image-filter run (local server): payouts https://signet.tachibtcscan.com/tx/c5130ee699c8758fc96c6048c84686091c03f76a3587d8e3a4218be02de7d7ba and https://signet.tachibtcscan.com/tx/de47b725f1a728eb25afbacdc2b23354900441f20781304115afeac0e208962f; refund (separate transfer) https://signet.tachibtcscan.com/tx/6b9b20208cf1353bf2d73d537eceb1e5dde594c205275331ad3bbcd86598d12c
- V3 matmul-v1 run (local server): payouts https://signet.tachibtcscan.com/tx/ec3a2f5c5123be06d82f56229f09d523a5e9bf2f5b522dda59928b9d185c6dad and https://signet.tachibtcscan.com/tx/395f8e416d7e65d20c3e5a160f1ae462272d4ac0a481e37a1e04791381be3aaf
- V3 montecarlo-pi-v1 run (local server): payouts https://signet.tachibtcscan.com/tx/a48b594008fc79acad5d7379168cec13925a40472b1c544b042b4dc819fbecab and https://signet.tachibtcscan.com/tx/fa0c7ec2029f308e80125a14e8fe7127eabe01889a39c7d915e462ddd1d0b132

**Reverted transaction (for the record):** a real duplicate payout reverted on-chain with `receipt used` (status 0): https://signet.tachibtcscan.com/tx/fd8331bf0aa1f1385c87a1d851cbc86835df51df73f2a53d7766b9f7fe5c7d47

**Contract rules.** `openJob` pulls the budget into escrow. `payout` is coordinator-only, requires a fresh `receiptId`, enforces `spent + amount <= budget`, and rejects a zero recipient or amount. `finalizeJob` refunds the remainder to the funder. Cost is measured per job at about 185 + 110 x N sats for N payouts (openJob 135, payout 110, finalize 50). Gas is paid in sats from VTXOs. Faucet BTC was boarded as VTXOs. The contract is unchanged in V3: payouts are per (job, worker) across all workloads.

**What the agent does on its own.** Within the budget and the limits above, the agent:
- discovers the devices that are available and filters them deterministically, per workload;
- plans the job (one LLM call, validated) and chooses the split across those devices;
- invites only selected devices, and joins only the ones that accept;
- replans when the device set changes meaningfully (debounced and capped; it never changes the spec, budget, or recipients);
- verifies every unit (sampled or probabilistic, not proof of computation) and accepts or rejects it;
- opens escrow, initiates each payout to the ENS-snapshotted recipient, and finalizes the job for the refund.

**What is off-chain.** The coordinator, the provider registry and presence, the invitation flow, all compute (browser Web Workers), the spot-checks, the uploads, the identity records on ENS Sepolia, the Gemini planner call, the telemetry, and the settlement journal are off-chain. On Tachi, only escrow, payouts and the refund happen.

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
- Recruitment: one recruitment per job, at most 2 rounds, at most 8 invitations per round. Each provider holds one pending invitation and is invited at most 6 times per minute. A recruit job waits up to 60 seconds for an eligible device when none is found at creation (commit `edb118f`); escrow opens only after recruitment.
- Uploads: held in server memory only, for 30 minutes, at most 2 per room, at most 4 MiB each.
- Acceptance pays nothing. One payout per (job, worker), enforced by a unique `receiptId` on-chain and by the journal before each send.

**Trusted services.** The coordinator operator, Railway (hosting), the Gemini API (planner), public RPCs (Sepolia `ethereum-sepolia-rpc.publicnode.com`, Signet `rpc-signet.tachibtc.com`), and `mempool.space` (signet API, used only by the board script).

**Tachi limitations.** Testnet only. The contract is a generic escrow and payout contract and does not use Bitcoin-native features. The coordinator can pay any address within the budget. Failed transactions still cost gas and nonce. A paid receipt that was journaled as failed is handled by recovery (REPORT.md P8, fixed; unit-tested, not exercised on-chain).

## Wallet

Each device's Tachi key is generated and kept in its own browser; it never reaches the coordinator. **My Wallet** (worker and provider pages) shows the on-chain tSWARM balance and Signet BTC fee funds (read-only `/api/wallet/:pubKey`), the ENS name, a copyable address, confirmed payouts with explorer links, a client-signed send with explicit confirmation, and key backup/restore with confirmations. tSWARM is a testnet token with no monetary value.

Identity persists per key: if a device proves its key but has lost its stored ENS name, the coordinator reuses the name it already issued to that address (re-resolved live; payout must match) instead of minting a new one. A different browser (for example a camera app's built-in browser after scanning a QR code) has a different key; back up and restore to keep one identity. If a key is lost, its funds cannot be recovered through ENS.

**Fees and sending.** Sending costs a few dozen Signet sats paid from the wallet's own Tachi VTXOs; the coordinator never pays. My Wallet shows the wallet's Signet funding address; the faucet is a human step and boarding sats into VTXOs is manual (`npx tsx packages/tachi/scripts/board.ts --key-file=<file>`). The client-side sign-and-relay path is verified on-chain with a funded treasury key (0.0001 tSWARM, receipt status 1, fee 52 sats, [bbebc60d…](https://signet.tachibtcscan.com/tx/0xbbebc60d3e260ac92b43211947396bdbc8c04c6d0ceaaa54e8d59a6f0384d615)); the full faucet → boarding → browser send flow has not been run end to end.

## Performance (measured)

Numbers recorded in docs/EVIDENCE.md. Public rows use the live site; local rows use one machine with headless browsers; physical rows are owner-reported phone runs on the public site.

| Measurement | Condition | Result | Source |
|---|---|---|---|
| Task-packet limiter fix (own bucket) | Local, 1024², 64 tiles | 1 browser median 881 ms; 2 browsers 575 ms; 3 browsers 689 ms. The variance is larger than the difference | EVIDENCE.md, "V3 integration" |
| Pipelining (persistent pool, bounded prefetch) | Local, 150 ms RTT proxy, 64 tiles | 1 browser 11.3 s → ~3.0 s; 2 browsers ~5.9 s → ~1.8 s; 3 browsers ~4.2 s → ~1.4 s. One 7.4 s outlier, not diagnosed | EVIDENCE.md, "Pipelining merged"; DECISIONS.md #14 |
| Public wall time, before V3 | Public, 64 tiles at 512² | 27 to 83 seconds across runs (network- and host-bound; tile cycle about 1.2 to 1.4 s) | EVIDENCE.md, "AirDrop-style recruitment — public" |
| Public wall time, V3 | Public, 64 tiles at 512², 2 recruited headless browsers | 5.6 s (image filter 20/20: 5.8 s) | EVIDENCE.md, "V3 public deployment" |
| Physical phones, V3 | Public, owner-reported | Image edge detection 96/96 tiles on 2 phones in 12.2 s (75 and 21 tiles); Monte Carlo 10,000,000 samples, 20/20 batches in 8.5 s; matmul 2×3·3×2, 2/2 units in 5.8 s | EVIDENCE.md, "V3 physical-device test" |

**Plainly:** distributed runs are not clearly faster than a single browser on the local machine. In the limiter row the variance exceeds the difference between 1, 2 and 3 browsers. The pipelining row shows lower times against a 150 ms latency proxy, with one unexplained 7.4 s outlier. It is a proxy, not a public measurement.

**Root cause of the slow early public runs.** The per-socket rate limiter silently dropped `task:completed` on fast tiles. Each dropped completion waited the 30-second assignment timeout. Task packets now have their own bucket (1500 tokens, refilled at 600 per second), measured by the v3-b workstream.

**Recruitment timing.** An early public run hit tile timeouts because a just-recruited device was dispatched before its UI listened. The server now waits up to 5 seconds for a readiness signal before dispatch (fixed in `77ae2af`).

## Live evidence

Full, dated records are in [docs/EVIDENCE.md](docs/EVIDENCE.md). The public deployment's exact build is reported by `GET /api/version` on the live URL.

**Scale, stated plainly.** Public V3 (`06c123f` and earlier V3 builds) is verified with recruitment and image filtering by headless browsers (independently checked on-chain), and by the owner on real phones for image filtering (2 phones), Monte Carlo and matmul (owner-reported, balances checked on-chain). Matmul, Monte Carlo, Leave job and consent changes are also verified on a local server with live ENS, Tachi and Gemini.

| Area | Status | Evidence |
|---|---|---|
| **V3 on the public deployment (`8690e83`)** | **Live-verified.** `/api/version` = 8690e83; ENS issuing, Tachi enabled, Gemini planning. Recruitment (no QR): 2 fresh browsers opted in, Gemini invited both, both accepted; 64/64 Mandelbrot tiles identical to the reference, wall 5.6 s; payouts [b5284db9…](https://signet.tachibtcscan.com/tx/0xb5284db9fa739a07c3961eb9af8acefde7ad5e3e15e0a93ce5be3905a056fea6), [e6308d3e…](https://signet.tachibtcscan.com/tx/0xe6308d3e5591e07fbd6f88b8c6e309e7b59583bc48d32f86dfd59e32bae665cd), refund to the escrow funder [5af7be26…](https://signet.tachibtcscan.com/tx/0x5af7be2655a51a31c0a7674013671be3e491353462d58f680a29cfde9534a259). Image filter: owner upload with consent, Gemini chose blur, only devices whose ENS records list `image-filter-v1` invited; 20/20 identical; payouts [d7dced45…](https://signet.tachibtcscan.com/tx/0xd7dced458bd71b316d3559dcd093500a04a35fd4347bab0d86717ebfb3ee92b0), [19954b4d…](https://signet.tachibtcscan.com/tx/0x19954b4d04d6f035f7788cf76bf693a5e26e5fd6c0baf46786fbce4bb953580b), refund [df501025…](https://signet.tachibtcscan.com/tx/0xdf50102554b0084d06cd75b351a66e2b4b0d6f124e79090d2dcb33cf73ae5203). All receipts status 1, names resolve to the paid addresses (architect-verified) | EVIDENCE.md, "V3 public deployment" |
| **V3 image-filter-v1, full flow (local)** | **Verified locally, live ENS, Tachi and Gemini.** Owner uploaded a 320×240 image with consent. Gemini chose blur (r=2). Two devices whose ENS records advertise `image-filter-v1` were recruited. 20/20 tiles, output byte-identical to the reference. Paid 0.00015360 tSWARM in total, refund 4.9998464 tSWARM as a separate transfer (escrow 5) | EVIDENCE.md, "V3 integration" |
| **V3 matmul-v1 (local)** | **Verified locally, live and paid.** 96×96 · 96×96, 4 of 4 units, result identical to the reference. Two payouts with receipt status 1 | EVIDENCE.md, "V3 integration" |
| **V3 montecarlo-pi-v1 (local)** | **Verified locally, live and paid.** 3,000,000 samples in 6 batches, π ≈ 3.14233 ± 0.00095, hit count identical to the reference. Two payouts with receipt status 1 | EVIDENCE.md, "V3 integration" |
| **V3 consent change (local)** | **Verified.** Consenting to image filtering updated only `swarmos.workloads`; the same name and payout address were kept. The job then completed and paid | EVIDENCE.md, "Returning identity + consent change" |
| **V3 regressions (local)** | Recruited Mandelbrot 64/64 identical; QR room flow 64/64 identical; pipelined recruited Mandelbrot 64/64 identical; pipelined image-filter 20/20 identical | EVIDENCE.md, "V3 integration" |
| **Recruit wait (local, `edb118f`)** | **Verified locally.** The provider was invited and recruited (1 of 1). Edge detection 48/48, escrow 10 tSWARM, payout 0.0009 confirmed, refund 9.999 tSWARM as a separate transfer, shown in the job summary | EVIDENCE.md, "V3 integration" |
| **Tests and security (V3)** | `npm test` 320 pass; typecheck clean. Adversarial 121 PASS / 0 FAIL / 6 INFO; payments 12/0; recruit 26/0 | EVIDENCE.md, "Wallet persistence + My Wallet", "Wallet: fund transaction fees" |
| **Physical phones on the public site (V3)** | **Owner-reported, balances checked on-chain.** Image edge detection on 2 phones (96/96 tiles, 12.2 s, payouts ≈ 0.0014 and 0.0004 tSWARM); Monte Carlo 10M samples (π = 3.142788, 0.002 tSWARM); matmul 2×3·3×2 (2/2, paid). Persistent identities `browser-je5w-ba77.swarmos.eth` (0x8eb240dB2D029B8996A55405B954e9b300B4e720, 3.172793 tSWARM, earnings since V2 preserved) and `tanuj-dffa.swarmos.eth` (0x01E330728C59B2D5d1ff4a6fDD99492E24E84673, 0.001401 tSWARM) | EVIDENCE.md, "V3 physical-device test" |
| **Per-device earnings (fix `010f448`)** | **Live-verified.** The phone test showed each worker the combined job total; now each device shows only its own confirmed payouts (public check: 0.0142 and 0.0172 tSWARM on two devices in one job, not 0.0315). Owner dashboard still lists all payouts | EVIDENCE.md, "V3 physical-device test" |
| **Wallet send mechanism** | **Verified on-chain with a funded treasury key** (owner-authorized one-off): 0.0001 tSWARM signed client-side and relayed via `/api/wallet/relay`, receipt status 1, fee 52 sats, [bbebc60d…](https://signet.tachibtcscan.com/tx/0xbbebc60d3e260ac92b43211947396bdbc8c04c6d0ceaaa54e8d59a6f0384d615). The full browser flow (faucet → boarding → send from a phone) has not been run end to end | EVIDENCE.md, "Wallet: fund transaction fees" |
| **Leave job (local, live ENS/Tachi)** | **Verified** with the real "Leave job" button: 4 in-flight tiles reassigned, leaver paid exactly for its 1 verified tile | EVIDENCE.md, "V3 final-pass checks" |
| **AirDrop-style recruitment, public deployment (V2)** | **Live-verified.** Two fresh browsers opened the public site (no QR, no room link), opted in, the owner submitted a task, Gemini planned and invited both, both accepted. Discovered 2, selected 2, invited 2, accepted 2, recruited 2. 64/64 tiles, identical image, no tile timeouts | EVIDENCE.md "AirDrop-style recruitment — LIVE VERIFIED on the PUBLIC deployment" |
| Recruitment payouts (public, V2) | **Live-verified:** 0.01818624 tSWARM and 0.01327104 tSWARM, receipts status 1, balances match | Transaction links above |
| Recruitment, local branch run | **Verified locally** with the same flow, Gemini planner and live ENS and Tachi; 64/64 tiles | EVIDENCE.md "AirDrop-style recruitment with Gemini planner" |
| Public deployment with ENS and Tachi enabled | **Live-verified** (V2). `/api/infra` shows ENS and settlement enabled and the Gemini planner | EVIDENCE.md "Public deployment with ENS + Tachi" |
| Key-ownership proof and returning-worker ENS re-claim (public, V2) | **Live-verified.** Two consecutive paid runs: names re-claimed with fresh proofs, one new subname after a valid proof, 16/16 and 64/64 tiles, identical images | EVIDENCE.md "Key-ownership proof + returning-worker ENS re-claim" |
| Public paid run, QR path (2 headless browsers, 512²) | **Live-verified:** 64/64 tiles, identical image, two ENS-issued subnames, two Tachi payouts with status 1 | EVIDENCE.md "Public deployment with ENS + Tachi" |
| Worker failure recovery (`--drop-one`) | **Live-verified.** One browser killed mid-job; the job completed with an identical image and 2 tiles were reassigned. The kill landed after about 1 to 2 s, so reassignment is shown on 2 tiles only | EVIDENCE.md "Worker failure recovery" |
| Milestone D (local server, 2 fresh browsers) | **Live-verified:** ENS-issued subnames with each browser's own payout address, Gemini plan, 64/64 verified tiles, two Tachi payouts checked against receipts and balances | EVIDENCE.md "Milestone D" |
| ENS on Sepolia: parent, orchestrator and device subnames, records, resolution | **Live-verified** | EVIDENCE.md "ENS follow-up"; deployments/ens-sepolia.json |
| ENS scoped-permission demo | **Live txs recorded** (grant, blank, restore). The `setAddress` rejection is an eth_call simulation | deployments/ens-permission-demo.json |
| Tachi Signet: boarding, deploys, smoke (escrow, payout, refund, on-chain duplicate revert) | **Live-verified** | EVIDENCE.md "Tachi (Bitcoin Signet)"; deployments/tachi-signet*.json |
| Runtime planner (Gemini) | **Live-verified:** one live call, `planner: llm`; injection text did not change the budget | EVIDENCE.md "Runtime planner (live)" |
| Compute loop, two headless browser contexts (local) | **Verified:** 64/64 tiles, 1024x1024 image byte-identical to reference | EVIDENCE.md "Milestone A" |
| Security suite | **121 PASS, 0 FAIL, 6 INFO** (V2 run and V3 integration run) | tests/security/REPORT.md |
| Recruitment security (R-1, R-2 fixed; R-3 to R-6 informational) | **26/26 live protocol checks; 23 unit tests** | tests/security/REPORT.md "Recruitment"; SECURITY.md |
| Payments and ENS boundary (P1 to P11) | **P1 to P10 fixed (P8 to P10 unit-tested; not exercised on-chain). P11 accepted trade-off** | tests/security/REPORT.md; SECURITY.md |
| Physical-device test (V2) | **Owner-reported:** all 11 checklist items passed on V2; V3 phone results are in the row above | EVIDENCE.md |
| Demo video | **Not recorded.** `docs/DEMO_SCRIPT.md` is a script only | docs/DEMO_SCRIPT.md |

## Repository layout

| Path | Purpose |
|---|---|
| `packages/shared` | Wire protocol, zod schemas, `LIMITS`, supported workloads and V3 workload contract (architect-owned) |
| `packages/compute` | Deterministic kernels: `mandelbrot-v1`, `image-filter-v1`, `matmul-v1`, `montecarlo-pi-v1`; tile partition, spot-check, palettes |
| `packages/ens` | ENS resolution, per-workload eligibility, and issuance adapter; scripts in `packages/ens/scripts` |
| `packages/tachi` | Tachi SDK adapter, settlement client; scripts in `packages/tachi/scripts` |
| `contracts/` | `SwarmToken.sol` (tSWARM test ERC-20), `SwarmSettlement.sol` (escrow, payouts) |
| `apps/server` | Express + Socket.IO coordinator: registry, recruiter, scheduler, planner, identity, uploads, settlement |
| `apps/web` | Vite + React owner and provider UI, Web Worker runtime, workload consent |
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
- **Image data is visible to participating devices.** A device that runs `image-filter-v1` receives the pixels of its tile plus a halo of the owner's image while the job runs. The owner must tick consent, and each device must have consented to the workload.
- **Matmul and image checks are sampled.** Up to 24 entries or pixels per unit are recomputed, so a wrong result that touches few entries can pass. Monte Carlo batches above 2M samples are recomputed only with probability 2M / batch size.
- **The coordinator remains centralized.** It schedules work, spot-checks results, holds the settlement key, uploads are kept in its memory, and it issues the ENS subnames.
- The spot-checks are probabilistic and are **not** proof of computation. For mandelbrot-v1 the check is 24 sampled pixels per tile.
- A key-ownership proof shows control of a key, not who operates the device.
- Self-reported device compute times are shown as self-reported. They do not set the price or the payout. Self-reported benchmark numbers influence which devices are selected and the planned share (REPORT.md R-3).
- **Leave job** is verified on a local server with live ENS/Tachi (real button), not yet on the public site.
- Uploads live only in server memory, so a restart drops them. Running jobs are also lost on restart.
- Public automated evidence uses headless browsers on one machine; phone results are owner-reported (balances and identities checked on-chain by the architect).
- Locally, distributed runs are not clearly faster than one browser. Public wall time is network- and host-bound (V3: about 5.6 s for 64 tiles on 2 recruited browsers; earlier V2 runs took 16 to 83 s).
- The device's test wallet key is stored in browser `localStorage`. Test assets only.
- Wallet fees: the Signet faucet is a human, captcha-gated step and boarding sats into VTXOs is manual (`board.ts --key-file`); the in-browser send is verified only as a mechanism with a funded key.
- The ENS scoped permission is resolver-wide per key, not per subname.
- **ENS Sepolia v2 redeploy (2026-12-07).** ENS pointed its shared Sepolia Universal Resolver at a new deployment. SwarmOS names live in the previous deployment, so the app pins the previous UniversalResolverV2 (`0x24e1d8e0…`, DECISIONS #15) and every name, record and payout address resolves unchanged there. Tools that use the current official resolver (including the ENS manager app) do not show `swarmos.eth` names until the parent is registered on the new deployment.
- Testnet only (Tachi Signet, ENS Sepolia). No audit.

## License

MIT. See [LICENSE](LICENSE).
