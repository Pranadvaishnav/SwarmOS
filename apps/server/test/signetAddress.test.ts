import { describe, expect, it } from 'vitest';
import { bech32m } from '@scure/base';
import { schnorr } from '@noble/curves/secp256k1';
import { signetTaprootAddress } from '../../web/src/lib/signetAddress';

// Same formula as packages/tachi/scripts/lib.ts `tb1p` (the derivation board.ts uses).
const boardTb1p = (xonlyHex: string) => bech32m.encode('tb', [1, ...bech32m.toWords(Buffer.from(xonlyHex, 'hex'))]);

describe('signet funding address', () => {
  it('matches board.ts tb1p for random keys', () => {
    for (let i = 0; i < 25; i++) {
      const x = Buffer.from(schnorr.getPublicKey(schnorr.utils.randomPrivateKey())).toString('hex');
      expect(signetTaprootAddress(x)).toBe(boardTb1p(x));
    }
  });
  it('known answer from docs/research/tachi.md (coordinator key, verified on signet)', () => {
    const addr = 'tb1p2qm6gupl6s97hc5w9p9k7hfnwcufpcaxl8g8gxpaz5gamegcpumsyxnfz7';
    const dec = bech32m.decode(addr as `tb1${string}`);
    const x = Buffer.from(bech32m.fromWords(dec.words.slice(1))).toString('hex');
    expect(x.startsWith('5037a470')).toBe(true);
    expect(signetTaprootAddress(x)).toBe(addr);
  });
  it('rejects malformed keys', () => { expect(() => signetTaprootAddress('abc')).toThrow(); });
});
