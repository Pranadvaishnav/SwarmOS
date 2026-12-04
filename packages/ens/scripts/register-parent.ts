/**
 * Register the SwarmOS parent name on Sepolia (ENSv2 ETHRegistrar, commit-reveal, fee in MockUSDC).
 *   tsx scripts/register-parent.ts --label swarmos [--simulate]
 * Flow: mint MockUSDC -> approve -> deploy PermissionedResolver proxy (VerifiableFactory) -> commit -> wait -> register.
 * If the deployer has no ETH (or --simulate), runs eth_call simulations of every step that can be simulated and exits.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { encodeFunctionData, formatEther, formatUnits, keccak256, parseAbi, parseEventLogs, toHex, zeroAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { proxyDeployedEventSnippet } from '@ensdomains/ensjs-abi/v2/verifiableFactory';
import * as roles from '@ensdomains/ensjs/utils/v2';
import { SEPOLIA, explorerTx } from '../src/index.js';
import { DEPLOYER, DEPLOYMENT_FILE, arg, client, readDeployment } from './_env.js';

const label = arg('label') ?? 'swarmos';
const duration = 31_536_000n;
const c = client(true);
const pc = c.publicClient;
const wallet = c.walletClient!;
const account = privateKeyToAccount(process.env.SEPOLIA_DEPLOYER_PRIVATE_KEY as Hex);
if (account.address.toLowerCase() !== DEPLOYER.toLowerCase()) throw new Error('deployer key/address mismatch');

const registrarAbi = parseAbi([
  'function isAvailable(string label) view returns (bool)',
  'function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)',
  'function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)',
  'function commit(bytes32 commitment)',
  'function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)',
]);
const erc20Abi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'function mint(address to, uint256 amount)',
]);
const factoryAbi = parseAbi(['function deployProxy(address implementation, uint256 salt, bytes data) returns (address)']);
const resolverInitAbi = parseAbi(['function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)']);

// All resolver roles + admin roles for the deployer (root resource).
const allRoles = Object.entries(roles)
  .filter(([k, v]) => /^RESOLVER_ROLE_/.test(k) && typeof v === 'bigint')
  .reduce((a, [, v]) => a | (v as bigint), 0n);

const dep: Record<string, any> = readDeployment();
const send = async (what: string, tx: Hex) => {
  const r = await pc.waitForTransactionReceipt({ hash: tx });
  if (r.status !== 'success') throw new Error(`${what} reverted ${tx}`);
  console.log(`${what}: ${explorerTx(tx)}`);
  return r;
};
const save = () => { mkdirSync(dirname(DEPLOYMENT_FILE), { recursive: true }); writeFileSync(DEPLOYMENT_FILE, JSON.stringify(dep, null, 2) + '\n'); };

const available = await pc.readContract({ address: SEPOLIA.ethRegistrar, abi: registrarAbi, functionName: 'isAvailable', args: [label] });
const [base, premium] = await pc.readContract({ address: SEPOLIA.ethRegistrar, abi: registrarAbi, functionName: 'getRegisterPrice', args: [label, duration, SEPOLIA.mockUsdc] });
const price = base + premium;
const eth = await pc.getBalance({ address: account.address });
console.log(`${label}.eth available=${available} price=${formatUnits(price, 6)} MockUSDC  deployer ETH=${formatEther(eth)}`);
if (!available && dep.parentName !== `${label}.eth`) throw new Error(`${label}.eth is not available`);

const implData = encodeFunctionData({ abi: resolverInitAbi, functionName: 'initialize', args: [[{ account: account.address, roleBitmap: allRoles }], []] });
const salt = BigInt(keccak256(toHex(`swarmos-resolver-${label}`)));

if (eth === 0n || process.argv.includes('--simulate')) {
  console.log('SIMULATION MODE (no ETH or --simulate): eth_call only, nothing broadcast');
  const sim = await pc.simulateContract({ account: account.address, address: SEPOLIA.verifiableFactory, abi: factoryAbi, functionName: 'deployProxy', args: [SEPOLIA.permissionedResolverImpl, salt, implData] });
  console.log(`deployProxy simulated OK -> predicted resolver ${sim.result}`);
  const secret = keccak256(toHex('simulation'));
  const commitment = await pc.readContract({ address: SEPOLIA.ethRegistrar, abi: registrarAbi, functionName: 'makeCommitment', args: [label, account.address, secret, zeroAddress, sim.result, duration, `0x${'00'.repeat(32)}`] });
  await pc.simulateContract({ account: account.address, address: SEPOLIA.ethRegistrar, abi: registrarAbi, functionName: 'commit', args: [commitment] });
  console.log(`commit simulated OK (commitment ${commitment})`);
  await pc.simulateContract({ account: account.address, address: SEPOLIA.mockUsdc, abi: erc20Abi, functionName: 'mint', args: [account.address, price] });
  console.log('MockUSDC.mint simulated OK');
  console.log('register cannot be simulated before commit matures; fund the deployer and rerun without --simulate.');
  process.exit(0);
}

if (!dep.mintedOrFunded) {
  const bal = await pc.readContract({ address: SEPOLIA.mockUsdc, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] });
  if (bal < price) await send('MockUSDC.mint', await wallet.writeContract({ account, chain: sepolia, address: SEPOLIA.mockUsdc, abi: erc20Abi, functionName: 'mint', args: [account.address, price - bal] }));
  const allow = await pc.readContract({ address: SEPOLIA.mockUsdc, abi: erc20Abi, functionName: 'allowance', args: [account.address, SEPOLIA.ethRegistrar] });
  if (allow < price) await send('MockUSDC.approve', await wallet.writeContract({ account, chain: sepolia, address: SEPOLIA.mockUsdc, abi: erc20Abi, functionName: 'approve', args: [SEPOLIA.ethRegistrar, price] }));
  dep.mintedOrFunded = true; save();
}
if (!dep.resolver) {
  const tx = await wallet.writeContract({ account, chain: sepolia, address: SEPOLIA.verifiableFactory, abi: factoryAbi, functionName: 'deployProxy', args: [SEPOLIA.permissionedResolverImpl, salt, implData] });
  const r = await send('deploy PermissionedResolver proxy', tx);
  const [ev] = parseEventLogs({ abi: proxyDeployedEventSnippet, logs: r.logs });
  dep.resolver = ev!.args.proxyAddress; dep.resolverDeployTx = tx; save();
}
const resolver = dep.resolver as Address;
if (!dep.commitTx) {
  dep.secret = keccak256(toHex(`${Date.now()}-${Math.random()}`));
  const commitment = await pc.readContract({ address: SEPOLIA.ethRegistrar, abi: registrarAbi, functionName: 'makeCommitment', args: [label, account.address, dep.secret, zeroAddress, resolver, duration, `0x${'00'.repeat(32)}`] });
  dep.commitTx = await wallet.writeContract({ account, chain: sepolia, address: SEPOLIA.ethRegistrar, abi: registrarAbi, functionName: 'commit', args: [commitment] });
  await send('commit', dep.commitTx); save();
  console.log('waiting 70s for MIN_COMMITMENT_AGE...');
  await new Promise((r) => setTimeout(r, 70_000));
}
if (!dep.registerTx) {
  dep.registerTx = await wallet.writeContract({ account, chain: sepolia, address: SEPOLIA.ethRegistrar, abi: registrarAbi, functionName: 'register', args: [label, account.address, dep.secret, zeroAddress, resolver, duration, SEPOLIA.mockUsdc, `0x${'00'.repeat(32)}`] });
  await send('register', dep.registerTx);
  dep.parentName = `${label}.eth`; dep.owner = account.address; dep.network = 'sepolia'; delete dep.secret; save();
}
console.log(`Registered ${dep.parentName}; resolver ${resolver}; saved ${DEPLOYMENT_FILE}`);
