import { formatEther, formatUnits, parseAbi } from 'viem';
import { SEPOLIA } from '../src/index.js';
import { CANDIDATE_PARENTS, DEPLOYER, client } from './_env.js';

const c = client();
const pc = c.publicClient;
const reg = parseAbi([
  'function isAvailable(string label) view returns (bool)',
  'function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)',
]);
const bal = await pc.getBalance({ address: DEPLOYER });
const gas = await pc.getGasPrice();
const usdc = await pc.readContract({ address: SEPOLIA.mockUsdc, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [DEPLOYER] });
console.log(`chain ${await pc.getChainId()}  deployer ${DEPLOYER}`);
console.log(`ETH balance: ${formatEther(bal)}  MockUSDC: ${formatUnits(usdc, 6)}  gasPrice: ${Number(gas) / 1e9} gwei`);
for (const label of CANDIDATE_PARENTS) {
  const avail = await pc.readContract({ address: SEPOLIA.ethRegistrar, abi: reg, functionName: 'isAvailable', args: [label] });
  let price: string;
  try {
    const [base, prem] = await pc.readContract({ address: SEPOLIA.ethRegistrar, abi: reg, functionName: 'getRegisterPrice', args: [label, 31536000n, SEPOLIA.mockUsdc] });
    price = `${formatUnits(base + prem, 6)} MockUSDC/yr`;
  } catch (e) { price = `price error: ${(e as Error).message.split('\n')[0]}`; }
  console.log(`${label}.eth available=${avail} price=${price}`);
}
// Conservative: mint+approve+deployProxy+commit+register ~1.5M gas, 3 seed multicalls ~0.9M gas, x2 headroom.
console.log(`Estimated Sepolia ETH needed (~2.4M gas x2 headroom @ current price): ${formatEther(gas * 2_400_000n * 2n)} ETH`);
const p = c.parentName;
if (p) console.log(`parent ${p}: resolver=${await pc.getEnsResolver({ name: p }).catch(() => null)}`);
process.exit(0);
