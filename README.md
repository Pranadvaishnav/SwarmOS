# SwarmOS

**Your agent. A thousand computers.**

SwarmOS lets an owner describe a compute job in plain language, and an agent turns it into a plan and recruits browsers that have opted in to help. Each device joins by QR code or link, is identified by an ENS name on Sepolia, and renders real Mandelbrot tiles in its Web Workers. The coordinator spot-checks every tile (probabilistic, not proof of computation) and pays each device in a test ERC-20 (tSWARM) on Tachi (Bitcoin Signet).

Testnet prototype. Test tokens only. See [SECURITY.md](SECURITY.md) for threat model and limitations.

## How it works

1. **Owner** creates a room and describes a job (for example, a render of a fractal view). The coordinator sets the budget, capped at 25 test tokens.
2. **Agent plans** the job. One LLM call (Gemini by default, Anthropic optional) proposes a render spec and per-device split. The output is validated against zod schemas and `LIMITS`; if it fails, a deterministic planner is used and labelled as such.
3. **Devices join** by QR code or link. Nothing starts until the device presses Start sharing. Each device runs a benchmark in a Web Worker.
4. **ENS identity.** The coordinator issues a subname per device on Sepolia carrying the device's payout address and capability records. Those records are resolved live, and only devices that advertise `mandelbrot-v1` are recruited.
5. **Tiles run** in Web Workers. The coordinator assigns single-use tile assignments and rejects stale, duplicate, or wrong-worker results. A dropped device's unfinished tiles are reassigned.
6. **Spot-check.** The coordinator recomputes 24 sampled pixels per tile. This is probabilistic coordinator-side verification, not proof of computation.
7. **Payout.** Accepted work is priced with the worker's ENS price and paid in tSWARM on Tachi Signet, one payout per (job, worker), enforced on-chain by a unique receipt id. The UI shows `confirmed` only after the receipt status is verified.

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
  Settle -- payout / escrow --> Tachi[(tSWARM on Tachi Signet)]
```

## Repository layout

| Path | Purpose |
|---|---|
| `packages/shared` | Wire protocol, zod schemas, `LIMITS`, supported workloads (architect-owned) |
| `packages/compute` | Deterministic `mandelbrot-v1` kernel, tile partition, spot-check, palettes |
| `packages/ens` | ENS resolution, eligibility, and registration adapter; scripts in `packages/ens/scripts` |
| `packages/tachi` | Tachi SDK adapter, settlement client; scripts in `packages/tachi/scripts` |
| `contracts/` | `SwarmToken.sol` (tSWARM test ERC-20), `SwarmSettlement.sol` (escrow, payouts) |
| `apps/server` | Express + Socket.IO coordinator: rooms, scheduler, planner, identity, settlement |
| `apps/web` | Vite + React owner and worker UI, Web Worker runtime |
| `tests/security` | Adversarial suite against a real server (`adversarial.mjs`, `payments.mjs`, `REPORT.md`) |
| `tests/e2e` | Multi-browser end-to-end loop (`loop.mjs`, with `--drop-one` and `--require-payments`) |
| `docs/` | `DECISIONS.md`, `STATE.md`, `EVIDENCE.md`, `BLOCKERS.md`, `DEMO_SCRIPT.md`, `PARTNERS.md`, research notes |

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

Copy `.env.example` to `.env` and fill in test keys only. Without an LLM key the deterministic planner is used. Without ENS or Tachi keys, identity and settlement report as disabled with a reason.

### Environment variable names

From `.env.example` (names only; never commit values):

- `PORT`, `PUBLIC_ORIGIN`
- `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `PLANNER_MODEL`
- `SEPOLIA_RPC_URL`, `SEPOLIA_DEPLOYER_PRIVATE_KEY`, `ENS_PARENT_NAME`
- `TACHI_RPC_URL`, `TACHI_COORDINATOR_PRIVATE_KEY`, `TACHI_DEMO_FUNDER_PRIVATE_KEY`

Also read by the code but not listed in `.env.example`: `DEMO_MAX_BUDGET`, `DEFAULT_WORKER_PRICE`, `ORCHESTRATOR_NAME`, `DATA_DIR`, `CORS_ORIGIN`, `ENS_DISABLED`, `SETTLEMENT_DISABLED`.

## How we use ENS

ENS (Sepolia, ENSv2) is where the coordinator records each device's identity (`packages/ens`, `apps/server/src/identity.ts`):

- **Issuer.** The coordinator is the centralized issuer. It registers the parent name `swarmos.eth` (`packages/ens/scripts/register-parent.ts`) and writes a subname per device as records on the parent's PermissionedResolver (`seed.ts`, `issue.ts`).
- **Records per device:** ENSIP-11 `addr` at the Tachi coin type (`0xD4434849`) as the payout address; ENSIP-26 `agent-context` and `agent-endpoint[web]`; custom text records `swarmos.workloads`, `swarmos.price`, and `swarmos.role`.
- **Live resolution.** `resolve()` reads the records and returns an eligibility verdict. A device is eligible only if it advertises `mandelbrot-v1`, has an integer price, and has a payout address. Failures return an ineligible identity with a reason and never throw.
- **Payout snapshot.** Recipient and price are taken from ENS at the device's first accepted tile and recorded with the payment.
- **Ownership proof (in progress).** Per DECISIONS.md #12, a device is to prove control of its payout key with a BIP-340 Schnorr signature over a single-use nonce before a name is issued, and returning devices re-claim their name instead of minting a new one. This is being implemented and is not yet verified in EVIDENCE.md. Until it lands, a claimed name is not proven.
- **Scoped permission demo.** `packages/ens/scripts/permission-demo.ts` granted an operator `ROLE_SET_TEXT` on the `swarmos.workloads` key, blanked and restored that record (eligibility flipped false, then true), and simulated a rejected `setAddress` (`deployments/ens-permission-demo.json`). The grant is resolver-wide per key, not per subname (see SECURITY.md).

## How we use Tachi

Tachi Signet is used through `@tachibtc/tachi-sdk-ts` (`packages/tachi`):

- **tSWARM** (`contracts/SwarmToken.sol`) is a test ERC-20 ("SwarmOS Test Credit").
- **SwarmSettlement** (`contracts/SwarmSettlement.sol`) escrows a job budget with `openJob`, pays each (job, worker) once via `payout` (unique receipt id, per-job budget ceiling, coordinator-only), and refunds the remainder on `finalizeJob`.
- **Receipts.** The coordinator sends transactions with the SDK signer, polls the receipt, and marks a payment `confirmed` only when `status === 1`.
- **Settlement journal.** Intent is written before each payout, so accepted-but-unsettled payouts are retried or recognised after a restart (`apps/server/src/journal.ts`).
- **Funding.** Faucet BTC was boarded as VTXOs; gas is paid in sats. Measured cost per job is about 185 + 110 x N sats for N payouts (EVIDENCE.md).
- **Deploy and smoke scripts:** `packages/tachi/scripts/deploy.ts`, `smoke.ts`, `balance.ts`.
- **Address note.** Tachi's EVM sender address for a key is derived from its BIP-340 x-only public key, so it can differ from the viem address for the same key. The SDK-derived address is used everywhere.

## Live evidence

Full, dated records are in [docs/EVIDENCE.md](docs/EVIDENCE.md). The public deployment's exact build is reported by `GET /api/version` on the live URL; this README does not hardcode a commit.

**Scale, stated plainly.** Evidence runs used two headless browsers on one machine, driven by the e2e harness, plus public runs that were also driven by headless browsers. A physical multi-device run has not been recorded.

| Area | Status | Evidence |
|---|---|---|
| Public URL https://swarmos-production.up.railway.app | **Live with ENS and Tachi enabled.** `/api/infra` shows ENS and settlement enabled and the Gemini planner; `/api/version` gives the deployed commit | EVIDENCE.md "Public deployment with ENS + Tachi" |
| Public paid run (2 headless browsers, 512²) | **Live-verified:** 64/64 tiles (33 + 31), identical image, two ENS-issued subnames, two Tachi payouts with status 1 | EVIDENCE.md "Public deployment with ENS + Tachi" |
| Milestone D (local server, 2 fresh browsers) | **Live-verified:** ENS-issued subnames with each browser's own payout address, Gemini plan, 64/64 verified tiles, two Tachi payouts independently checked against receipts and balances | EVIDENCE.md "Milestone D" |
| Worker failure recovery (`--drop-one`) | **Live-verified:** one browser killed mid-job; job completed with an identical image; 2 tiles reassigned to the survivor. The kill landed after about 1 to 2 s, so the reassignment is shown on 2 tiles only | EVIDENCE.md "Worker failure recovery" |
| ENS on Sepolia: `swarmos.eth`, orchestrator and worker subnames, records, resolution | **Live-verified.** `orchestrator.swarmos.eth` `agent-endpoint[web]` points at the public URL | EVIDENCE.md "ENS (Sepolia)" and "ENS follow-up"; deployments/ens-sepolia.json |
| ENS scoped-permission demo | **Live txs recorded** (grant, blank, restore). The `setAddress` rejection is an eth_call simulation, not a broadcast | deployments/ens-permission-demo.json |
| Tachi Signet: VTXO boarding, tSWARM and SwarmSettlement deployed, smoke run (escrow, payout, refund, on-chain duplicate revert) | **Live-verified** | EVIDENCE.md "Tachi (Bitcoin Signet)"; deployments/tachi-signet*.json |
| Runtime planner (Gemini) | **Live-verified:** one live call, `planner: llm`; injection text did not change the budget | EVIDENCE.md "Runtime planner (live)" |
| Compute loop, two headless browser contexts (local) | **Verified:** 64/64 tiles, 1024x1024 image byte-identical to reference | EVIDENCE.md "Milestone A" |
| Security suite | **121 PASS, 0 FAIL, 6 INFO** | tests/security/REPORT.md |
| Payments boundary regression | **Fixed P1 to P7** (escrow leak on cancel, job-create race, error-text key leak and others). P8 to P10 are open in the report and being fixed. P11 is an accepted trade-off | tests/security/REPORT.md, "Payments / ENS boundary regression"; SECURITY.md |
| Physical multi-device test | **Pending.** Not yet run on real phones | EVIDENCE.md |
| Demo video | **Not recorded.** `docs/DEMO_SCRIPT.md` is a script only | docs/DEMO_SCRIPT.md |

Transaction links (full hashes are also in EVIDENCE.md and deployments/):
- Public paid run payouts: https://signet.tachibtcscan.com/tx/1b666f273110cb21f97410ad4a909515bc84fa29d7db4cb9428c5668ad07003d and https://signet.tachibtcscan.com/tx/3f3030f73d8a4520d1b84074badd7ad4f88760a0d745196bd673d0e028555bd0
- Worker failure recovery payouts: https://signet.tachibtcscan.com/tx/841598436499fb89d1d6f42ffcf5ae4a45c17cd640d64032b2e2c23770448460 (dropped worker) and https://signet.tachibtcscan.com/tx/f048bb15c4408506c5393f48cde978cd58a41a794756aeac9edbcfc5f45a23bc (survivor)
- Milestone D payouts: https://signet.tachibtcscan.com/tx/361c80c9ac373abf137a786f40989338354c378e1e8d0d002069d7bd03c45b83 and https://signet.tachibtcscan.com/tx/cc1bf4773ddddf5d3f58721ec105a93b2a7a69a09171c679f2169d44154eb78f
- On-chain duplicate payout revert (status 0, `receipt used`): https://signet.tachibtcscan.com/tx/fd8331bf0aa1f1385c87a1d851cbc86835df51df73f2a53d7766b9f7fe5c7d47
- Sepolia ENS `orchestrator.swarmos.eth` endpoint update: https://sepolia.etherscan.io/tx/0x74c9a56aec9efc530173b1d16df795e80e7cc57b4eecb05adfc25cf6b22d4f5a

## Honest limitations

The full list is in [SECURITY.md](SECURITY.md). The most important points:

- The coordinator is centralized. It schedules work, spot-checks tiles, holds the settlement key, and issues the ENS subnames.
- Spot-checks (24 pixels per tile) are probabilistic and are **not** proof of computation.
- Device identity is issued by the coordinator. Ownership proof of payout keys is in progress, so a claimed name is not yet proven.
- The worker's test wallet key is stored in browser `localStorage`. Test assets only.
- The ENS scoped permission is resolver-wide per key, not per subname.
- Running jobs are lost on restart.
- Evidence so far is two headless browsers, not a physical multi-device deployment. No demo video has been recorded.
- Testnet only (Tachi Signet, ENS Sepolia). No audit.
