# ENS research and design (SwarmOS)

Researched 2026-12-05 from docs.ens.domains. Items marked UNVERIFIED-ONCHAIN were read from docs/ensjs source only, not exercised with a funded tx.

## Key finding: Sepolia now runs ENSv2
https://docs.ens.domains/learn/deployments says the ENSv1 Sepolia contracts "still exist but are no longer in use"; the Sepolia Universal Resolver and ENS apps point at ENSv2. Registrations happen only in ENSv2, and the fee is an ERC-20 (Sepolia MockUSDC, public `mint`, no access control), not ETH. We verified live: `ur.integration-tests.eth` resolves to `0x2222...2222` (the official ENSv2-ready marker, https://docs.ens.domains/web/ensv2-readiness) through viem 2.x, and the code exists at all addresses below.

Addresses (official deployments page; identical to `@ensdomains/ensjs@5.4.0` `clients/chain.js`):
| Contract | Sepolia address |
|---|---|
| ETHRegistrar (v2) | 0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3 |
| ETHRegistry (v2) | 0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4 |
| VerifiableFactory | 0xda70306c98e97ece36f997a21368e53298572991 |
| PermissionedResolverImpl | 0x115eb53f0c60696633855f90b138178fb40b2b2c |
| MockUSDC | 0x240b0316df57887dbbe58b586508b19e633a14aa |
| UniversalResolver (proxy, do not hard-code in reads) | 0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe |

## ENSIP status
| ENSIP | Status | Keys / schema | Sepolia usable today | Used by us |
|---|---|---|---|---|
| ENSIP-9 / ENSIP-11 multichain addr | 11 is Final (https://docs.ens.domains/ensip/11) | `addr(node, coinType)`; EVM coinType = `0x80000000 | chainId` | Yes (resolver `setAddress(name, coinType, bytes)`; EVM coinTypes accept only 0 or 20-byte values) | YES: Tachi payout |
| ENSIP-26 agent text records | Draft (https://docs.ens.domains/ensip/26) | `agent-context` (free-form), `agent-endpoint[<protocol>]` with protocols `mcp`, `a2a`, `web` (value is a URL) | Plain ENSIP-5 text records, so yes | YES: `agent-context`, `agent-endpoint[web]` |
| ENSIP-25 agent registry verification | Draft (https://docs.ens.domains/ensip/25) | text key `agent-registration[<ERC-7930 registry>][<agentId>]`, any non-empty value = attestation | Text record, yes; needs an ERC-8004 registry entry we do not have | NO (out of scope) |
| ENSIP-28 name-owned accounts | Draft, created 2026-08-13 (https://docs.ens.domains/ensip/28) | `accounts[<chainId>]`, `accounts-chains`, `accounts[<chainId>][<account>]` with EIP-712 consent signatures | Text records, yes | NO |
| ENSIP-31 payment preferences | Draft, created 2026-09-10 (https://docs.ens.domains/ensip/31) | `payment-preference` as an ENSIP-24 data record, concatenated ERC-7930 entries (token or native-chain) | Needs `setData`; PermissionedResolver has it | NO: Tachi payout is a plain ENSIP-11 addr; preference lists are for token choice we do not need |

No ENS standard exists for "supported compute workloads" or price, so we use namespaced keys.

## Schema (decided)
- Payout: `addr` at coinType `0xD4434849` (= `0x80000000 | 0x54434849`; chainId 0x54434849 < 0x80000000 so the ENSIP-11 rule applies; unit-tested). Note: 0x54434849 is ASCII "TCHI".
- `agent-context` (ENSIP-26): human description.
- `agent-endpoint[web]` (ENSIP-26): optional worker/coordinator URL -> `ResolvedIdentity.endpoint`.
- `swarmos.workloads`: comma-separated workload ids (e.g. `mandelbrot-v1`).
- `swarmos.price`: integer string, test-token base units per megapixel-kiloiteration.
- `swarmos.role`: `worker` | `orchestrator`.
Eligible = valid non-zero payout AND required workload advertised AND integer price. Otherwise `eligible:false` with a `reason`.

## ENSv2 scoped-permission demo (PermissionedResolver + EAC)
Sources: https://docs.ens.domains/ensv2/permissioned-resolver, /ensv2/enhanced-access-control, /ensv2/verifiable-factory, ensjs `wallet/v2/resolver/grantResolverRoles`.
- Roles (bit values, admin = `role << 128`): `ROLE_SET_ADDRESS` 1<<0, `ROLE_SET_TEXT` 1<<4, `ROLE_SET_CONTENTHASH` 1<<8, `ROLE_SET_ABI` 1<<12, `ROLE_SET_INTERFACE` 1<<16, `ROLE_SET_NAME` 1<<20, `ROLE_SET_DATA` 1<<24, `ROLE_LINK` 1<<28, `ROLE_CAN_NAME` 1<<120, `ROLE_UPGRADE` 1<<124.
- `grantSetterRoles(bytes setter, address account)` scopes `ROLE_SET_TEXT` to ONE text key (resource = keccak256(key bytes)) or `ROLE_SET_ADDRESS` to ONE coinType. A root grant covers all.
- Answer: YES, feasible on Sepolia. A worker operator can be granted `setText` for `swarmos.workloads` (or any single key) without any `ROLE_SET_ADDRESS`, so it cannot change the payout address. Implemented as `client.grantTextOperator(operator, key)`. Not yet exercised with a funded transaction (UNVERIFIED-ONCHAIN).
- Limitation (documented by ENS): argument-scoped grants apply to every name served by that resolver instance, not one subname. Per-worker isolation would need a resolver (or UserRegistry subname) per worker.

## Path chosen for subnames
Parent `<x>.eth` is registered via the v2 ETHRegistrar with a freshly deployed PermissionedResolver proxy (VerifiableFactory.deployProxy, initialised with all roles for the deployer) as its resolver. Worker names are created as wildcard subname records on the parent resolver (https://docs.ens.domains/ensv2/subnames "Option 1"): ONE `multicall([setText..., setAddress...])` per worker with the DNS-encoded full name. No registry tx, no subregistry/UserRegistry deploy, so it is the cheapest path and needs no wallet on the browser side. Trade-off: subnames are resolver records, not owned tokens (the server key controls them; fine for the demo). Subname resolution through the Universal Resolver wildcard is per the docs but UNVERIFIED-ONCHAIN until the parent is registered. NameWrapper/registry `setSubnodeRecord` are ENSv1 and no longer used on Sepolia.

## ens-cli
https://github.com/ensdomains/ens-cli: "Agent-native CLI ... Not production-ready", preview only, installed via pkg.pr.new. Read commands plus `register commit|reveal`, `set`, `resolver deploy`, `subname create`, `--chain sepolia`; write commands only emit unsigned calldata JSON. We did not run it (unaudited remote install); our scripts use viem + ensjs ABIs directly and are pinned to the same contract addresses.

## Current evidence (no funding yet)
- Deployer 0xe3f3EA5d7E6F20709Aa9C708c66Cb54AF0F9eD49 has 0 Sepolia ETH and 0 MockUSDC (read via RPC, chain 11155111).
- `swarmos.eth`, `swarm-os.eth`, `swarmosagent.eth` all `isAvailable == true`; price 8.000021 MockUSDC/year (free to mint).
- Gas price ~0.00045 gwei; estimated total need under 0.0001 ETH. Ask for 0.01 Sepolia ETH to leave headroom.
- eth_call simulation succeeded for: `deployProxy` (predicted resolver 0x6a84EaFf33f39bC98DC931F54B9fe043659F40Aa), `commit`, `MockUSDC.mint`. `register` and the record multicalls cannot be simulated before the parent exists.
- No tx hashes yet; none are fabricated. After funding, run: `npx tsx packages/ens/scripts/register-parent.ts --label swarmos`, then `seed.ts`, then `resolve.ts <name>`; results land in `deployments/ens-sepolia.json`.

## Sources
ENSIP-11 https://docs.ens.domains/ensip/11 · ENSIP-25 /ensip/25 · ENSIP-26 /ensip/26 · ENSIP-28 /ensip/28 · ENSIP-31 /ensip/31 · https://docs.ens.domains/ensv2/overview · /ensv2/eth-registrar · /ensv2/subnames · /ensv2/permissioned-resolver · /ensv2/enhanced-access-control · /ensv2/tutorial-app-developers · /web/ensv2-readiness · /learn/deployments

## Permission demo (ready, not yet run: needs funding)
`packages/ens/scripts/permission-demo.ts <workerName>` generates/loads `ENS_OPERATOR_PRIVATE_KEY` (appended to .env, never printed), funds the operator 0.0005 ETH, grants it `ROLE_SET_TEXT` scoped to `swarmos.workloads` (`grantSetterRoles`), then: (a) operator blanks the key and the worker becomes ineligible ("workload ... not advertised"), (b) operator restores `mandelbrot-v1` and it is eligible again, (c) operator `setAddress(0xD4434849)` is checked with eth_call and must revert (it holds no `ROLE_SET_ADDRESS`). Output: `deployments/ens-permission-demo.json`.
CAVEAT (ENS docs, /ensv2/permissioned-resolver): argument-scoped grants apply resolver-wide, i.e. to that key on EVERY name served by the parent's resolver, not to a single subname. The operator cannot touch payout or any other key, but it could blank `swarmos.workloads` on any sibling worker. Per-worker isolation would need one resolver per worker.
Only the generic pieces were verifiable without funds (typecheck, encoding, input validation); the revert reason for (c) is unobserved until run.
