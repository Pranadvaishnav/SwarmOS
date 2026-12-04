import { client, identity, need, RPC_URL, tb1p } from "./lib.js";

const c = client();
console.log("rpc", RPC_URL);
for (const name of ["TACHI_COORDINATOR_PRIVATE_KEY", "TACHI_DEMO_FUNDER_PRIVATE_KEY"]) {
  const id = identity(need(name));
  const a = await c.getAddress(id.pubKey);
  const nonce = await c.getEvmNonce(id.pubKey);
  console.log(name.replace("_PRIVATE_KEY", ""), { evm: id.evm, xonlyPubKey: id.pubKey, tb1p: tb1p(id.pubKey), sats: a.balance_sat, vtxos: a.vtxo_count, evmNonce: nonce.toString() });
}
