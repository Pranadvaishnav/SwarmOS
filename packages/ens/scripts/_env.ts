import { config } from 'dotenv';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Hex } from 'viem';
import { createEnsClient } from '../src/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
config({ path: resolve(root, '.env') });
export const DEPLOYMENT_FILE = resolve(root, 'deployments/ens-sepolia.json');
export const DEPLOYER = '0xe3f3EA5d7E6F20709Aa9C708c66Cb54AF0F9eD49';
export const CANDIDATE_PARENTS = ['swarmos', 'swarm-os', 'swarmosagent'];

export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
export function readDeployment(): Record<string, any> {
  return existsSync(DEPLOYMENT_FILE) ? JSON.parse(readFileSync(DEPLOYMENT_FILE, 'utf8')) : {};
}
export function parentName(): string | undefined {
  return arg('parent') ?? process.env.ENS_PARENT_NAME ?? readDeployment().parentName;
}
export function client(write = false) {
  const rpcUrl = process.env.SEPOLIA_RPC_URL;
  if (!rpcUrl) throw new Error('SEPOLIA_RPC_URL missing in .env');
  const privateKey = write ? (process.env.SEPOLIA_DEPLOYER_PRIVATE_KEY as Hex | undefined) : undefined;
  if (write && !privateKey) throw new Error('SEPOLIA_DEPLOYER_PRIVATE_KEY missing in .env');
  return createEnsClient({ rpcUrl, privateKey, parentName: parentName() });
}
