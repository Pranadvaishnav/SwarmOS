import { useCallback, useEffect, useState } from 'react';
import { exportWalletKey, loadOrCreateWallet, parseKeyHex, replaceWalletKey } from '../../wallet';
import { estimateSend, explorerTx, fetchWallet, isAddress, parseAmount, sendToken, waitConfirmed } from '../../lib/tachiSend';
import type { Estimate, WalletInfo } from '../../lib/tachiSend';
import { fmtToken, shortHex } from '../../lib/format';
import { l1Utxos, signetTaprootAddress } from '../../lib/signetAddress';
import type { L1Utxo } from '../../lib/signetAddress';

interface Sent { txHash: string; to: string; amount: string; status: 'pending' | 'confirmed' | 'reverted'; ts: number }
const sentKey = (a: string) => 'swarmos.sent.v1.' + a;
const loadSent = (a: string): Sent[] => { try { return JSON.parse(localStorage.getItem(sentKey(a)) ?? '[]'); } catch { return []; } };
const saveSent = (a: string, l: Sent[]) => localStorage.setItem(sentKey(a), JSON.stringify(l.slice(0, 30)));

/** Browser wallet: balance, history, send, backup/restore. Keys never leave the browser; the coordinator only reads chain state and relays signed hex. */
export function WalletPanel({ ensName }: { ensName?: string | null }) {
  const w = loadOrCreateWallet();
  const [info, setInfo] = useState<WalletInfo | null>(null);
  const [err, setErr] = useState('');
  const [sent, setSent] = useState<Sent[]>(() => loadSent(w.address));
  const [copied, setCopied] = useState(false);
  const refresh = useCallback(() => { setErr(''); fetchWallet(w.pubKey).then(setInfo, (e) => setErr(String(e.message ?? e))); }, [w.pubKey]);
  useEffect(refresh, [refresh]);

  // fund fees: public L1 funding address + a poll while waiting
  const fundAddr = signetTaprootAddress(w.pubKey);
  const [l1, setL1] = useState<L1Utxo[] | null>(null); const [l1err, setL1err] = useState(''); const [watch, setWatch] = useState(false); const [fcopied, setFcopied] = useState(false);
  const checkL1 = useCallback(() => { l1Utxos(fundAddr).then((u) => { setL1(u); setL1err(''); }, () => setL1err('Could not reach the signet explorer.')); refresh(); }, [fundAddr, refresh]);
  useEffect(() => { if (!watch) return; checkL1(); const t = setInterval(checkL1, 20_000); return () => clearInterval(t); }, [watch, checkL1]);
  const l1Total = (l1 ?? []).reduce((a, u) => a + u.value, 0);

  // send
  const [to, setTo] = useState(''); const [amt, setAmt] = useState('');
  const [est, setEst] = useState<Estimate | null>(null); const [ok, setOk] = useState(false); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState('');
  const amount = parseAmount(amt);
  const bal = info ? BigInt(info.balance) : 0n;
  const problem = !to ? '' : !isAddress(to) ? 'Not a valid address (0x + 40 hex).' : to.toLowerCase() === w.address ? 'That is your own address.' : amt && amount === null ? 'Amount must be a number with at most 18 decimals.' : amount !== null && amount <= 0n ? 'Amount must be above zero.' : amount !== null && amount > bal ? 'More than your balance.' : '';
  const canReview = !!info && isAddress(to) && amount !== null && amount > 0n && !problem;
  const review = async () => {
    setMsg(''); setEst(null); setOk(false); setBusy(true);
    try { setEst(await estimateSend(w.pubKey, to, amount!)); } catch (e) { setMsg(String((e as Error).message)); } finally { setBusy(false); }
  };
  const noFees = !!est && !!info && !info.spendable.some((v) => BigInt(v.amount) >= est.feeSats);
  const doSend = async () => {
    if (!info || !est || amount === null) return;
    setBusy(true); setMsg('');
    try {
      const hash = await sendToken(w.pubKey, info, to, amount, est);
      const rec: Sent = { txHash: hash, to, amount: amount.toString(), status: 'pending', ts: Date.now() };
      let list = [rec, ...sent]; setSent(list); saveSent(w.address, list);
      setMsg('Submitted. Waiting for the on-chain receipt…'); setEst(null); setOk(false);
      const st = await waitConfirmed(hash);
      if (st !== 'pending') { list = list.map((x) => (x.txHash === hash ? { ...x, status: st } : x)); setSent(list); saveSent(w.address, list); }
      setMsg(st === 'confirmed' ? 'Confirmed on Tachi Signet.' : st === 'reverted' ? 'The transaction reverted on-chain.' : 'Still pending; check the explorer.');
      refresh();
    } catch (e) { setMsg(String((e as Error).message)); } finally { setBusy(false); }
  };

  // backup / restore
  const [askExport, setAskExport] = useState(false); const [key, setKey] = useState<string | null>(null);
  const [imp, setImp] = useState(''); const parsed = imp ? parseKeyHex(imp) : null; const [backedUp, setBackedUp] = useState(false);
  const copy = (t: string) => { void navigator.clipboard?.writeText(t); setCopied(true); setTimeout(() => setCopied(false), 1500); };
  const restore = () => { if (parsed?.ok && backedUp) { replaceWalletKey(parsed.key); location.reload(); } };

  return (
    <section className="panel wallet-panel" aria-labelledby="h-wallet">
      <h2 id="h-wallet">My Wallet</h2>
      <p className="testnote">tSWARM is a testnet token with no monetary value. This wallet is created in this browser; the key never leaves it.</p>
      <dl className="kv">
        <div><dt>ENS name</dt><dd className="mono">{ensName ?? 'not issued yet'}</dd></div>
        <div><dt>Address</dt><dd className="mono" title={w.address}>{shortHex(w.address, 8, 6)} <button type="button" className="linkbtn" onClick={() => copy(w.address)}>{copied ? 'copied' : 'copy'}</button></dd></div>
        <div><dt>tSWARM balance (on-chain)</dt><dd className="mono">{info ? fmtToken(info.balance, 6) : err ? '—' : '…'} <button type="button" className="linkbtn" onClick={refresh}>refresh</button></dd></div>
        <div><dt>Signet BTC for fees</dt><dd className="mono">{info ? `${info.feeSats} sats` : '…'}</dd></div>
      </dl>
      {err && <p className="note warn" role="alert">Could not read the chain: {err}</p>}

      <h3 className="eyebrow">Fund transaction fees</h3>
      <p className="note">Sending tSWARM costs a few hundred sats of Signet BTC, paid from this wallet. The coordinator never pays fees for you. Signet BTC is test money with no value.</p>
      <div className="wallet">
        <span className="eyebrow">Your Signet funding address (send Signet BTC here)</span>
        <span className="mono keybox" style={{ wordBreak: 'break-all' }}>{fundAddr}</span>
        <button type="button" className="linkbtn" onClick={() => { void navigator.clipboard?.writeText(fundAddr); setFcopied(true); setTimeout(() => setFcopied(false), 1500); }}>{fcopied ? 'copied' : 'copy address'}</button>
      </div>
      <ol className="note" style={{ paddingLeft: 18, margin: '4px 0' }}>
        <li>Get Signet BTC from the Tachi Signet faucet and paste the address above. No official faucet link is published in this project's docs or the Tachi SDK, so none is linked here: ask the Tachi team. Their faucet is a human, captcha-gated step.</li>
        <li>Wait for 1 confirmation on Signet (about an hour has been observed).</li>
        <li>The funds then have to be moved onto the Tachi ledger ("boarding") with a deposit transaction signed by this wallet key. That step is not available inside this page yet. On your own computer, export this key (below), save it to a local file, and run <span className="mono">npx tsx packages/tachi/scripts/board.ts --key-file=&lt;file&gt;</span> from the repository. It signs one TxDeposit (fee 2 sats) locally and waits for the VTXO; the key is never sent anywhere. Run it once per deposit and delete the file afterwards. Until boarding is done, "Signet BTC for fees" above stays at 0 and sending is blocked.</li>
        <li>Once it shows sats above, you can send tSWARM below.</li>
      </ol>
      <div className="row" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="btn" onClick={() => { setWatch(true); checkL1(); }}>{watch ? 'Checking every 20 s…' : 'I sent funds: check now and watch'}</button>
        {watch && <button type="button" className="linkbtn" onClick={() => setWatch(false)}>stop watching</button>}
      </div>
      {l1err && <p className="note warn">{l1err}</p>}
      {l1 && <p className="note">On Signet L1 at this address: {l1.length === 0 ? 'nothing yet' : `${l1Total} sats (${l1.every((u) => u.confirmed) ? 'confirmed' : 'waiting for confirmation'}), not yet usable for fees until boarded`}. Tachi fee balance: {info ? `${info.feeSats} sats` : '…'}.</p>}

      <h3 className="eyebrow">Confirmed transactions</h3>
      {info && info.history.length === 0 && sent.length === 0 && <p className="note">No transactions yet.</p>}
      <ul className="note" style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {info?.history.map((h) => <li key={h.txHash}>in {fmtToken(h.amount)} tSWARM · <a href={explorerTx(h.txHash)} target="_blank" rel="noreferrer" className="mono">{shortHex(h.txHash, 8, 6)}</a></li>)}
        {sent.map((s) => <li key={s.txHash}>out {fmtToken(s.amount)} to <span className="mono">{shortHex(s.to, 6, 4)}</span> · {s.status} · <a href={explorerTx(s.txHash)} target="_blank" rel="noreferrer" className="mono">{shortHex(s.txHash, 8, 6)}</a></li>)}
      </ul>
      {info && <p className="note">Source: {info.historySource}.</p>}

      <h3 className="eyebrow">Send tSWARM</h3>
      <div className="row" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <input className="mono" placeholder="Recipient address 0x…" value={to} onChange={(e) => { setTo(e.target.value.trim()); setEst(null); setOk(false); }} aria-label="Recipient address" />
        <input className="mono" placeholder="Amount (tSWARM)" value={amt} onChange={(e) => { setAmt(e.target.value); setEst(null); setOk(false); }} aria-label="Amount" inputMode="decimal" />
        {problem && <span className="note warn">{problem}</span>}
        {info && info.feeSats === 0 && <span className="note warn">This wallet holds no Signet BTC, so it cannot pay network fees and sending is unavailable. The coordinator never pays fees for you.</span>}
        <button type="button" className="btn" disabled={!canReview || busy} onClick={review}>{busy && !est ? 'Estimating…' : 'Review transfer'}</button>
      </div>
      {est && amount !== null && (
        <div className="warnbox" role="alert">
          <p>Send <b>{fmtToken(amount, 6)} tSWARM</b> to <span className="mono">{to}</span></p>
          <p>Network fee up to {est.feeSats.toString()} sats (paid from your own Signet BTC).</p>
          {!est.wouldSucceed && <p>The network says this transfer would fail: {est.error}</p>}
          {noFees && <p>Not enough Signet BTC for the fee (needs a single spendable output of at least {est.feeSats.toString()} sats). Sending is blocked.</p>}
          <label><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> I confirm the address and amount; transfers cannot be reversed.</label>
          <button type="button" className="btn primary" disabled={!ok || busy || noFees || !est.wouldSucceed} onClick={doSend}>{busy ? 'Sending…' : 'Sign and send'}</button>
        </div>
      )}
      {msg && <p className="note" role="status">{msg}</p>}

      <h3 className="eyebrow">Backup and restore</h3>
      <p className="note">If this key is lost, funds cannot be recovered through ENS. A different browser (for example a camera app's built-in browser after scanning a QR code) has a different wallet: back up here and restore there to keep one identity.</p>
      {!askExport && key == null && <button type="button" className="linkbtn" onClick={() => setAskExport(true)}>Export key…</button>}
      {askExport && key == null && (
        <div className="warnbox" role="alert">
          <p>Anyone who sees this key controls this wallet. Do not share it, paste it into other sites, or screenshot it.</p>
          <div className="row"><button type="button" className="btn" onClick={() => setKey(exportWalletKey() ?? '')}>I understand, reveal key</button><button type="button" className="btn" onClick={() => setAskExport(false)}>Cancel</button></div>
        </div>
      )}
      {key != null && <div className="warnbox"><code className="mono keybox">{key || 'no key found'}</code><div className="row"><button type="button" className="linkbtn" onClick={() => copy(key)}>copy</button><button type="button" className="linkbtn" onClick={() => { setKey(null); setAskExport(false); }}>Hide</button></div></div>}
      <input className="mono" placeholder="Restore: paste a 64-hex private key" value={imp} onChange={(e) => { setImp(e.target.value); setBackedUp(false); }} aria-label="Key to import" autoComplete="off" spellCheck={false} />
      {parsed && !parsed.ok && <span className="note warn">{parsed.error}</span>}
      {parsed?.ok && (
        <div className="warnbox" role="alert">
          <p>This key controls <span className="mono">{parsed.address}</span>{parsed.address === w.address ? ' (the wallet you already have).' : '.'}</p>
          {parsed.address !== w.address && <>
            <p>Replacing switches this browser to that wallet. Your current key is kept in this browser under a backup slot, but export it first if it holds anything.</p>
            <label><input type="checkbox" checked={backedUp} onChange={(e) => setBackedUp(e.target.checked)} /> My current key is backed up (or its balance is 0).</label>
            <button type="button" className="btn" disabled={!backedUp} onClick={restore}>Replace key and reload</button>
          </>}
        </div>
      )}
      <p className="note">After a restore the page reloads and re-claims the ENS name for that address through the normal key-ownership proof.</p>
    </section>
  );
}
