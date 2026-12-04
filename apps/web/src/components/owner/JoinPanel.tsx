import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

export function JoinPanel({ roomId, workerCount }: { roomId: string; workerCount: number }) {
  const [base, setBase] = useState(location.origin);
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);
  const joinUrl = `${base.trim().replace(/\/$/, '')}/?room=${roomId}`;
  const local = /localhost|127\.0\.0\.1/.test(base);

  useEffect(() => {
    let live = true;
    QRCode.toDataURL(joinUrl, { margin: 1, width: 360, color: { dark: '#0d0f12', light: '#f4f6f8' }, errorCorrectionLevel: 'M' }).then((u) => live && setQr(u)).catch(() => live && setQr(''));
    return () => { live = false; };
  }, [joinUrl]);

  const copy = async () => {
    try { await navigator.clipboard.writeText(joinUrl); } catch { /* clipboard may be unavailable on http */ }
    setCopied(true); setTimeout(() => setCopied(false), 1500);
  };

  return (
    <section className="panel join" aria-labelledby="h-join">
      <h2 id="h-join">{workerCount ? 'Add another device' : 'Scan to add a device'}</h2>
      <div className="qr">{qr ? <img src={qr} alt={`QR code for ${joinUrl}`} width={180} height={180} /> : <div className="qr-ph" />}</div>
      <div className="linkrow">
        <a className="mono joinurl" href={joinUrl} target="_blank" rel="noreferrer">{joinUrl}</a>
        <button type="button" className="btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
      <label className="field">
        <span className="eyebrow">Public base URL</span>
        <input className="mono" value={base} onChange={(e) => setBase(e.target.value)} spellCheck={false} aria-describedby="base-hint" />
      </label>
      <p id="base-hint" className={'note' + (local ? ' warn' : '')}>
        {local ? 'localhost is not reachable from a phone. Enter your LAN IP or public URL, e.g. http://192.168.1.20:5173.' : 'Phones must be able to reach this address.'}
      </p>
    </section>
  );
}
