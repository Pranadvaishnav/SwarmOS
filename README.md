# SwarmOS

**Your agent. A thousand computers.**

**Live demo:** https://swarmos-production.up.railway.app (exact deployed commit: `GET /api/version` on that URL)

SwarmOS lets an owner describe a compute job in plain language, and an agent turns it into a plan and recruits browsers that have opted in to help. Each device joins by QR code or link, gets an ENS name on Sepolia that carries its payout address, and renders real Mandelbrot tiles in its Web Workers. The coordinator spot-checks every tile (probabilistic, not proof of computation) and pays each device in a test ERC-20 (tSWARM) on Tachi (Bitcoin Signet).

Testnet prototype. Test tokens only. See [SECURITY.md](SECURITY.md) for the threat model and limitations, and [docs/SUBMISSION.md](docs/SUBMISSION.md) for the submission checklist.

## How it works

1. **Owner** creates a room and describes a job. The coordinator sets the budget, capped at 25 test tokens (5 on the public deployment).
2. **Agent plans.** One LLM call (Gemini by default, Anthropic optional) proposes a render spec and a split across devices. The output is validated against zod schemas and `LIMITS`. If validation fails, a deterministic planner is used and labelled as such.
3. **Devices join** by QR code or link. Nothing starts until the device presses Start sharing. Each device benchmarks itself in a Web Worker.
4. **ENS identity.** The coordinator issues a subname per device on Sepolia. The device signs a proof of its payout key. Records are resolved live, and only devices that advertise `mandelbrot-v1` are recruited.
5. **Tiles run** in Web Workers. The coordinator assigns single-use tile assignments and rejects stale, duplicate, or wrong-worker results. A dropped device's unfinished tiles are reassigned.
6. **Spot-check.** The coordinator recomputes 24 sampled pixels per tile. This is probabilistic coordinator-side verification, **not** proof of computation.
7. **Payout.** Accepted work is priced with the device's ENS price and paid in tSWARM on Tachi Signet, one payout per (job, worker). The receipt id is unique on-chain. The UI shows `confirmed` only after the receipt status is verified.

## Architecture

```mermaid
flowchart LR
  Owner[Owner browser<br/>React UI] -- Socket.IO --> Server
  Device[Device browser<br/>Web Worker runtime] -- Socket.IO --> Server
  subgraph Server[Coordinator - Express + Socket.IO]
    Planner[Planner<br/>Gemini / Anthropic / deterministic]
    Sched[Scheduler<br/>single-use assignments, spot-check]
    Ident[Identity<br/>ENS resolve + issue]
    Settle[Settlement<br/>journal + payouts]
  end
  Planner --> Sched
  Ident --> Sched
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
| `swarmos.price` | custom | Integer price in tSWARM base units, used for payment |
| `swarmos.role` | custom | Role label (worker or orchestrator) |

**How resolution drives eligibility and payout.** `resolve()` reads the records and returns an eligibility verdict. A device is eligible only if it advertises `mandelbrot-v1`, has an integer price, and has a payout address. Failures return an ineligible identity with a reason and never throw into the scheduler. The recipient and price are taken at the device's first accepted tile and recorded with the payment. Later record changes or reconnects do not redirect it.

**Key-ownership proof and re-claim.** Before a name is issued, the device signs a BIP-340 Schnorr message over a single-use nonce, the room, and its payout address. The server checks that the proof key maps to that address. A claimed name must resolve to the proven address. A returning device re-claims its name with a fresh proof and no new mint. Verified on the public deployment (see Live evidence).

**Verification.** Anyone can check a name independently:

```bash
cd packages/ens
npx tsx scripts/resolve.ts <name>.swarmos.eth      # prints live records and eligibility
```

**Names are issued at runtime.** No worker identity is hardcoded. The coordinator writes a subname per device when it joins. The only fixed names are the parent `swarmos.eth` and the orchestrator subname.

**ENSv2 features actually used:**
- ENSv2 on Sepolia. The parent is registered with the ENSv2 registrar (`register-parent.ts`, commit-reveal). The PermissionedResolver is at `0x6a84EaFf33f39bC98DC931F54B9fe043659F40Aa` (`deployments/ens-sepolia.json`).
- Worker subnames are written as records on the parent's PermissionedResolver, one multicall per name (`seed.ts`, `issue.ts`).
- Scoped permission: `packages/ens/scripts/permission-demo.ts` granted an operator `ROLE_SET_TEXT` on the `swarmos.workloads` key, blanked and restored it (eligibility flipped false, then true), and simulated a rejected `setAddress` (`deployments/ens-permission-demo.json`).
- **Caveat:** the grant is resolver-wide per key, not per subname. An operator with it could blank that record on a sibling device. Per-device isolation would need one resolver per device.

**Links.** Parent and orchestrator transactions, and the scoped-permission grant, are in `deployments/ens-sepolia.json` and `deployments/ens-permission-demo.json`. Successful transactions:
- Orchestrator seed: https://sepolia.etherscan.io/tx/0x9e15d13ad7fed540ae3c2b19bf7f7f80c496fd367f4fa26d05584a0c352151af
- Orchestrator endpoint record: https://sepolia.etherscan.io/tx/0x74c9a56aec9efc530173b1d16df795e80e7cc57b4eecb05adfc25cf6b22d4f5a
- Device subname issuance (public run): https://sepolia.etherscan.io/tx/0x0744256e01b2791be959bb8a9ce9a7819ef05e1b894b45d0c1219d2eefd313da and https://sepolia.etherscan.io/tx/0x62db4b380b60be1e690780de32720309561574e1123ae5e13fa48ffd45e40733
- Device subname issuance (proof run): https://sepolia.etherscan.io/tx/0xe12316a818f12abb7dee49e9ba5c67e9758d77fe29bf560c4c96d2ba6883ada3

**Live names you can resolve yourself** (Sepolia, `npx tsx packages/ens/scripts/resolve.ts <name>`):
- `orchestrator.swarmos.eth`: the agent. `agent-endpoint[web]` = https://swarmos-production.up.railway.app (set in https://sepolia.etherscan.io/tx/0x74c9a56aec9efc530173b1d16df795e80e7cc57b4eecb05adfc25cf6b22d4f5a)
- `browser-ff83-a374.swarmos.eth` → payout `0x9302598C8d057e147b64A77666aD510538Ad3531` (returning worker; re-claimed with a key proof, paid in two public runs)
- `browser-gndf-9afb.swarmos.eth` → payout `0xBA146DF9C61e47B40B1696999d54e4bFcd342472` (issued after a key proof, then re-claimed)
- `browser-rri4-bcec.swarmos.eth` → `0xe1AF61eaA5dbe2dB8D83F7B0d1bF049de8ec3600`, `browser-vtu9-7528.swarmos.eth` → `0x8dB5a7A64C9F973ba23d0cfBAe45C302103458CD` (milestone D run)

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
- Public paid run payouts: https://signet.tachibtcscan.com/tx/1b666f273110cb21f97410ad4a909515bc84fa29d7db4cb9428c5668ad07003d and https://signet.tachibtcscan.com/tx/3f3030f73d8a4520d1b84074badd7ad4f88760a0d745196bd673d0e028555bd0
- Key-proof run payouts: https://signet.tachibtcscan.com/tx/8b30e7894a5536becfa873043b788bcbaee1f7b8e283e707634a60d8a877593b, https://signet.tachibtcscan.com/tx/f8edbedd15114079b8b7d068ad82b8d7381c3e4fdd5001451a7b0d30a879fa8b, https://signet.tachibtcscan.com/tx/808c0ebee4985d38aefeb572fbf39a9a2360e6eb385dec9907d6c745d3293e7b, and https://signet.tachibtcscan.com/tx/1c67a9b5c6f8eb5fe9789308c1602dabf0bd5fe2205af01c34b2c1716eda7e9a
- Worker-failure run payouts: https://signet.tachibtcscan.com/tx/841598436499fb89d1d6f42ffcf5ae4a45c17cd640d64032b2e2c23770448460 (dropped worker) and https://signet.tachibtcscan.com/tx/f048bb15c4408506c5393f48cde978cd58a41a794756aeac9edbcfc5f45a23bc (survivor)
- Milestone D payouts: https://signet.tachibtcscan.com/tx/361c80c9ac373abf137a786f40989338354c378e1e8d0d002069d7bd03c45b83 and https://signet.tachibtcscan.com/tx/cc1bf4773ddddf5d3f58721ec105a93b2a7a69a09171c679f2169d44154eb78f

**Reverted transaction (for the record):** a real duplicate payout reverted on-chain with `receipt used` (status 0): https://signet.tachibtcscan.com/tx/fd8331bf0aa1f1385c87a1d851cbc86835df51df73f2a53d7766b9f7fe5c7d47

**Contract rules.** `openJob` pulls the budget into escrow. `payout` is coordinator-only, requires a fresh `receiptId`, enforces `spent + amount <= budget`, and rejects a zero recipient or amount. `finalizeJob` refunds the remainder to the funder. Cost is measured per job at about 185 + 110 x N sats for N payouts (openJob 135, payout 110, finalize 50). Gas is paid in sats from VTXOs. Faucet BTC was boarded as VTXOs.

**What the agent does on its own.** Within the budget and the limits above, the agent:
- plans the job (one LLM call, validated) and chooses the split across devices;
- recruits only devices whose ENS records pass the eligibility check;
- replans when the device set changes meaningfully (debounced and capped; it never changes the spec, budget, or recipients);
- spot-checks every tile (probabilistic, not proof of computation) and accepts or rejects it;
- opens escrow, initiates each payout to the ENS-snapshotted recipient, and finalizes the job for the refund.

**What is off-chain.** The coordinator, its scheduler, all compute (Mandelbrot tiles in browsers), the spot-checks, the identity records on ENS Sepolia, the Gemini planner call, and the settlement journal are off-chain. Only escrow, payouts, and the refund are on Tachi.

**Key custody.**
- Coordinator Tachi key: server-side environment variable only (`TACHI_COORDINATOR_PRIVATE_KEY`). It signs payouts.
- ENS issuer key: server-side environment variable only (`SEPOLIA_DEPLOYER_PRIVATE_KEY`). It writes records.
- Funder key: local scripts only (`TACHI_DEMO_FUNDER_PRIVATE_KEY` for deploy, approve, smoke). The server does not read it.
- Worker keys: generated in each browser and stored in `localStorage`. Test assets only. Not secure key storage.

**Spending controls.**
- The funder's approval to the settlement contract is bounded: 200 tSWARM at deploy, re-set to 500 tSWARM later (`d124fc…`).
- An escrow capacity guard fails a job before compute if the allowance or balance, minus in-flight escrow, cannot cover it. Capacity is shown in `/api/infra`.
- Public per-job budget cap: 5 tSWARM. The protocol maximum is 25.
- Job limits: 5 jobs per 10 minutes per room and 30 per hour globally. Name issuance: 8 per room and 60 per hour globally.
- One payout per (job, worker), enforced by a unique `receiptId` on-chain and by the journal before each send.

**Trusted services.** The coordinator operator, Railway (hosting), the Gemini API (planner), public RPCs (Sepolia `ethereum-sepolia-rpc.publicnode.com`, Signet `rpc-signet.tachibtc.com`), and `mempool.space` (signet API, used only by the board script).

**Tachi limitations.** Testnet only. The contract is a generic escrow and payout contract and does not use Bitcoin-native features. The coordinator can pay any address within the budget. Failed transactions still cost gas and nonce. A paid receipt that was journaled as failed is handled by recovery (REPORT.md P8, fixed; unit-tested, not exercised on-chain).

## Live evidence

Full, dated records are in [docs/EVIDENCE.md](docs/EVIDENCE.md). The public deployment's exact build is reported by `GET /api/version` on the live URL.

**Scale, stated plainly.** Evidence runs used two headless browsers on one machine, driven by the e2e harness, plus public runs driven by headless browsers. A physical multi-device run has not been recorded.

| Area | Status | Evidence |
|---|---|---|
| Public deployment with ENS and Tachi enabled | **Live-verified.** `/api/infra` shows ENS and settlement enabled and the Gemini planner | EVIDENCE.md "Public deployment with ENS + Tachi" |
| Key-ownership proof and returning-worker ENS re-claim (public) | **Live-verified.** Two consecutive paid runs: names re-claimed with fresh proofs, one new subname after a valid proof, 16/16 and 64/64 tiles, identical images | EVIDENCE.md "Key-ownership proof + returning-worker ENS re-claim" |
| Public paid run (2 headless browsers, 512²) | **Live-verified:** 64/64 tiles, identical image, two ENS-issued subnames, two Tachi payouts with status 1 | EVIDENCE.md "Public deployment with ENS + Tachi" |
| Worker failure recovery (`--drop-one`) | **Live-verified.** One browser killed mid-job; the job completed with an identical image and 2 tiles were reassigned. The kill landed after about 1 to 2 s, so reassignment is shown on 2 tiles only | EVIDENCE.md "Worker failure recovery" |
| Milestone D (local server, 2 fresh browsers) | **Live-verified:** ENS-issued subnames with each browser's own payout address, Gemini plan, 64/64 verified tiles, two Tachi payouts checked against receipts and balances | EVIDENCE.md "Milestone D" |
| ENS on Sepolia: parent, orchestrator and worker subnames, records, resolution | **Live-verified** | EVIDENCE.md "ENS follow-up"; deployments/ens-sepolia.json |
| ENS scoped-permission demo | **Live txs recorded** (grant, blank, restore). The `setAddress` rejection is an eth_call simulation | deployments/ens-permission-demo.json |
| Tachi Signet: boarding, deploys, smoke (escrow, payout, refund, on-chain duplicate revert) | **Live-verified** | EVIDENCE.md "Tachi (Bitcoin Signet)"; deployments/tachi-signet*.json |
| Runtime planner (Gemini) | **Live-verified:** one live call, `planner: llm`; injection text did not change the budget | EVIDENCE.md "Runtime planner (live)" |
| Compute loop, two headless browser contexts (local) | **Verified:** 64/64 tiles, 1024x1024 image byte-identical to reference | EVIDENCE.md "Milestone A" |
| Security suite | **121 PASS, 0 FAIL, 6 INFO** | tests/security/REPORT.md |
| Payments and ENS boundary (P1 to P11) | **P1 to P7 fixed and deployed. P8 to P10 fixed (unit-tested; not exercised on-chain). P11 accepted trade-off** | tests/security/REPORT.md; SECURITY.md |
| Physical multi-device run | **Pending.** Not yet run on real phones | EVIDENCE.md |
| Demo video | **Not recorded.** `docs/DEMO_SCRIPT.md` is a script only | docs/DEMO_SCRIPT.md |

## Repository layout

| Path | Purpose |
|---|---|
| `packages/shared` | Wire protocol, zod schemas, `LIMITS`, supported workloads (architect-owned) |
| `packages/compute` | Deterministic `mandelbrot-v1` kernel, tile partition, spot-check, palettes |
| `packages/ens` | ENS resolution, eligibility, and issuance adapter; scripts in `packages/ens/scripts` |
| `packages/tachi` | Tachi SDK adapter, settlement client; scripts in `packages/tachi/scripts` |
| `contracts/` | `SwarmToken.sol` (tSWARM test ERC-20), `SwarmSettlement.sol` (escrow, payouts) |
| `apps/server` | Express + Socket.IO coordinator: rooms, scheduler, planner, identity, settlement |
| `apps/web` | Vite + React owner and worker UI, Web Worker runtime |
| `deployments/` | Deployment manifests: `ens-sepolia.json`, `ens-permission-demo.json`, `tachi-signet.json`, `tachi-signet-smoke.json` |
| `tests/security` | Adversarial suite (`adversarial.mjs`), payments suite (`payments.mjs`), `REPORT.md` |
| `tests/e2e` | Multi-browser end-to-end loop (`loop.mjs`, with `--drop-one` and `--require-payments`) |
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

- The coordinator is centralized. It schedules work, spot-checks tiles, holds the settlement key, and issues the ENS subnames.
- Spot-checks (24 pixels per tile) are probabilistic and are **not** proof of computation.
- A key-ownership proof shows control of a key, not who operates the device.
- The worker's test wallet key is stored in browser `localStorage`. Test assets only.
- The ENS scoped permission is resolver-wide per key, not per subname.
- Running jobs are lost on restart.
- Evidence is two headless browsers plus public runs, not a physical multi-device deployment. No demo video has been recorded.
- Testnet only (Tachi Signet, ENS Sepolia). No audit.

## License

MIT. See [LICENSE](LICENSE).
