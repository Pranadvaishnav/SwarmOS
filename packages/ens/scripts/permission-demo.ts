/**
 * ENSv2 scoped-permission demo.   tsx scripts/permission-demo.ts <workerName>   (e.g. worker-alpha.swarmos.eth)
 *
 * An operator wallet is granted ROLE_SET_TEXT for ONE key (swarmos.workloads) on the parent's PermissionedResolver.
 *  (a) operator blanks swarmos.workloads  -> resolveAgent => ineligible ("workload not advertised")
 *  (b) operator restores "mandelbrot-v1"  -> eligible again
 *  (c) operator tries setAddress(Tachi coinType) -> must revert (no ROLE_SET_ADDRESS); shown via eth_call.
 * CAVEAT (ENS docs): the setter-scoped grant applies to every name served by this resolver instance, not to one
 * subname. So this operator could edit swarmos.workloads on ANY name under the parent, but nothing else.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { encodeFunctionData, formatEther, parseAbi, parseEther, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { normalize, packetToBytes } from 'viem/ens';
import { KEYS, TACHI_COIN_TYPE, createEnsClient, explorerTx } from '../src/index.js';
import { DEPLOYMENT_FILE, client, parentName } from './_env.js';

const worker = process.argv[2];
if (!worker || worker.startsWith('--')) throw new Error('usage: permission-demo.ts <workerName>');
const name = normalize(worker);
const parent = parentName();
if (!parent) throw new Error('no parent: run register-parent.ts first (or set ENS_PARENT_NAME)');
const ENV_FILE = resolve(dirname(DEPLOYMENT_FILE), '../.env');
const OUT = resolve(dirname(DEPLOYMENT_FILE), 'ens-permission-demo.json');

// Operator key: load or generate+append to .env. Never printed.
let opKey = process.env.ENS_OPERATOR_PRIVATE_KEY as Hex | undefined;
if (!opKey) {
  opKey = generatePrivateKey();
  const env = readFileSync(ENV_FILE, 'utf8');
  appendFileSync(ENV_FILE, `${env.endsWith('\n') ? '' : '\n'}ENS_OPERATOR_PRIVATE_KEY=${opKey}\n`);
  console.log('Generated operator key and appended to .env (not printed).');
}
const operator = privateKeyToAccount(opKey).address;

const admin = client(true);
const op = createEnsClient({ rpcUrl: process.env.SEPOLIA_RPC_URL!, privateKey: opKey, parentName: parent });
const pc = admin.publicClient;
const log: Record<string, unknown> = { network: 'sepolia', parent, worker: name, operator, scopedKey: KEYS.workloads, steps: [] as unknown[] };
const step = (s: Record<string, unknown>) => { (log.steps as unknown[]).push(s); console.log(JSON.stringify(s)); };
const save = () => { mkdirSync(dirname(OUT), { recursive: true }); writeFileSync(OUT, JSON.stringify(log, null, 2) + '\n'); };
const ropts = { requiredWorkload: 'mandelbrot-v1', bypassCache: true };

// 0. Pre-state must be eligible.
const before = await admin.resolveAgent(name, ropts);
if (!before.eligible) throw new Error(`${name} must start eligible, got: ${before.reason}`);
step({ step: 'before', eligible: true, workloads: before.workloads });

// 1. Fund operator with gas if needed.
if ((await pc.getBalance({ address: operator })) < parseEther('0.0002')) {
  const hash = await admin.walletClient!.sendTransaction({ account: admin.walletClient!.account!, chain: sepolia, to: operator, value: parseEther('0.0005') });
  await pc.waitForTransactionReceipt({ hash });
  step({ step: 'fund-operator-0.0005-ETH', tx: hash, url: explorerTx(hash) });
}

// 2. Deployer grants operator ROLE_SET_TEXT for ONE key.
const grant = await admin.grantTextOperator(operator, KEYS.workloads);
step({ step: 'grant-ROLE_SET_TEXT-scoped-to-swarmos.workloads', tx: grant.hash, url: grant.explorerUrl,
  caveat: 'grant is resolver-wide (all names on this resolver), scoped by KEY not by subname' });

// (a) operator blanks workloads.
const a = await op.updateRecords(name, { texts: { [KEYS.workloads]: '' } });
const afterA = await admin.resolveAgent(name, ropts);
step({ step: 'a-operator-blank-workloads', tx: a.txs[0]!.hash, url: a.txs[0]!.explorerUrl, eligible: afterA.eligible, reason: afterA.reason });
if (afterA.eligible || !/not advertised/.test(afterA.reason ?? '')) throw new Error('expected ineligible: workload not advertised');

// (b) operator restores.
const b = await op.updateRecords(name, { texts: { [KEYS.workloads]: 'mandelbrot-v1' } });
const afterB = await admin.resolveAgent(name, ropts);
step({ step: 'b-operator-restore-workloads', tx: b.txs[0]!.hash, url: b.txs[0]!.explorerUrl, eligible: afterB.eligible });
if (!afterB.eligible) throw new Error('expected eligible after restore');

// (c) operator tries to redirect payout: must revert. eth_call only (no gas spent).
const resolverAddr = await pc.getEnsResolver({ name });
const data = encodeFunctionData({
  abi: parseAbi(['function setAddress(bytes name, uint256 coinType, bytes addressBytes)']),
  functionName: 'setAddress', args: [toHex(packetToBytes(name)), TACHI_COIN_TYPE, operator],
});
let revert = 'UNEXPECTED: call did not revert';
let reverted = false;
try { await pc.call({ account: operator as Address, to: resolverAddr, data }); }
catch (e) { reverted = true; revert = (e as Error).message.split('\n').slice(0, 4).join(' | '); }
step({ step: 'c-operator-setAddress-simulated', reverted, revert });
if (!reverted) throw new Error('SECURITY: operator could set payout address');
const payoutAfter = (await admin.resolveAgent(name, ropts)).payoutAddress;
step({ step: 'payout-unchanged', payoutAddress: payoutAfter, operatorBalanceETH: formatEther(await pc.getBalance({ address: operator })) });
save();
console.log(`Wrote ${OUT}`);
process.exit(0);
