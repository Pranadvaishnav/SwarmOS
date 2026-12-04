# Tachi research notes (verified 2026-12-05 unless marked UNVERIFIED)

## Facts verified against live signet / SDK 0.3.0
- RPC `https://rpc-signet.tachibtc.com`; explorer tx URL format `https://signet.tachibtcscan.com/tx/<hash>` (from docs.tachibtc.com/evm; no address path documented). Receipt hash has no 0x prefix in `evmTxHash`; our `explorerTx()` strips any 0x.
- Wallet = a 32-byte secp256k1 key. `pubKey = hex(schnorr.getPublicKey(priv))` (x-only, `@noble/curves`), signer = `(h) => schnorr.sign(h, priv)`, `msg.sender = evmAddressFromPubKey(pubKey)`.
- GOTCHA: that EVM address is NOT always the viem `privateKeyToAddress(key)`. BIP-340 x-only keys force even-Y, so for odd-Y keys the address differs. Both of our keys differ:
  - coordinator: viem 0x7F56...c89c, Tachi msg.sender `0x12973f478f0c0fd8d098168199b96abe4b4c1a61`
  - funder: viem 0xb80B...00E0, Tachi msg.sender `0x7e6b43280598f78157599adb90307761043b4be1`
  Always use the SDK-derived address for ownership, balances and approvals (`createTachiSender().address`).
- Account lookup works with the x-only pubkey hex or a `tb1p...` address: `client.getAddress(tb1p)` returned the same pubkey (verified). Balance/VTXOs/nonce via `getAddress`, `getAddressVtxos`, `getEvmNonce(pubKey)`.
  - coordinator pubkey `5037a470...0f37`, tb1p `tb1p2qm6gupl6s97hc5w9p9k7hfnwcufpcaxl8g8gxpaz5gamegcpumsyxnfz7`
  - funder pubkey `ee68272d...bbd0`, tb1p `tb1pae5zwtwe6x6acd0g7vspp5hsl5s6xlca306aay5wh0l5kyjzh0gqcf94qd`
- Gas VTXO selection (our adapter): one unspent, unlocked VTXO with amount >= `maxGasFeeSats` as sole input, no outputs; unused gas returns as a refund VTXO (appears after the receipt). Writes are serialized so only one VTXO/nonce is in flight.
- `evmCall` simulation works unauthenticated and without funds. Real signet simulation of our bytecode: SwarmToken deploy 464,332 gas; SwarmSettlement deploy 738,217 gas (both < 1M cap, status 1). Gas limit = sim*1.3+30k, capped 1M. At 1 millisat/gas, 1M gas reserves 1000 sats.
- `sendEvmTx` returns after CheckTx only; we poll `getEvmReceipt` (rejects until applied) and require `status === 1`.

## Funding model (VERIFIED on signet, 2026-12-05)
- Faucet (human, Cloudflare-gated) paid ON-CHAIN signet BTC to a plain P2TR output whose key is our untweaked x-only pubkey (the tb1p address is bech32m of the x-only key; tx aab351eb...039e, output script `5120<xonly>`). Tachi does not auto-credit it.
- `GET /tachi_depositStatus?txid=&vout=` (not in SDK 0.3.0; listed as `getDepositStatus` in docs API reference) returned `l1_mempool` -> `claimable` (min_confirmations 1, observed at 3 confs).
- Boarding = signed TxDeposit envelope: `buildTachiTxDeposit({userXOnly, amountSats, nonce:0n, feeSats})` -> `signTachiTx` -> `broadcastTachiTx(url=/tachi_txBroadcastSync)` -> `waitForVtxoCommit(vtxoIdFromDeposit(tx,0))` (`@tachibtc/taurus-vault-core`). The signer is `{publicKey: xonly, signSchnorr}` with our raw key, so no BIP-86 tweak or vault is needed.
- GOTCHA: default feeSats 0 is rejected (`fee below minimum`, code 8); feeSats 2 worked and the VTXO was credited at the full amount (200000 / 100000). Sign once and never re-sign on retry (deposits are not idempotent).
- After boarding `depositStatus` still read `claimed:false` (cosmetic/unexplained). Do not run board.ts twice: it would mint a second deposit for the same outpoint.
- Signet block time observed ~1h wait for first confirmation of a 1.3 sat/vB tx; plan for it.
- Script: `packages/tachi/scripts/board.ts`. Evidence and tx links: docs/EVIDENCE.md.
- Per-tx gas VTXO cost (real): openJob 135 sats, payout 110, finalizeJob 50, reverted duplicate 30; job = 185 + 110*N sats.

## Contracts and adapter
- `contracts/SwarmToken.sol`, `contracts/SwarmSettlement.sol`; compiled by `packages/tachi/scripts/compile.ts` (solc 0.8.28, evmVersion cancun, optimizer 200) to `contracts/out/` (gitignored) and `packages/tachi/src/abi.ts`.
- Local tests (`npm test --workspace packages/tachi`, @ethereumjs/evm cancun): valid payout, duplicate receipt, over budget (and exact-budget ok), unauthorized caller (openJob/payout/finalize/setCoordinator), zero recipient/amount, payout after finalize, refund on finalize, unapproved funder, gas < 150k for openJob. These run on a local EVM, not on Tachi.
- Run order once funded: `npx tsx packages/tachi/scripts/deploy.ts` then `npx tsx packages/tachi/scripts/smoke.ts` (writes `deployments/tachi-signet.json`, `deployments/tachi-signet-smoke.json`).
- Smoke duplicate/over-budget/unauthorized rejections are SIMULATED, plus one real on-chain revert (see EVIDENCE.md). Older note: duplicate rejection was SIMULATED (evmCall plus client pre-simulation throwing `SettlementError('rejected')`); nothing reverts on-chain because failed txs still cost gas.
- Failed on-chain txs still spend inputs, gas and nonce; always check receipt status.
