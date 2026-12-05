/**
 * (V3 workload shots) Visual QA: real headless Chrome/Edge via CDP, driving the real UI against a running server + vite.
 *   node --import tsx apps/web/scripts/shots.mjs --url=http://localhost:5183 [--out=docs/screenshots]
 * The provider device is a real browser (real Web Worker compute). Nothing is simulated.
 */
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, existsSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const URL_ = arg('url', 'http://localhost:5183'); const OUT = arg('out', 'docs/screenshots'); mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exe = [process.env.BROWSER_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => p && existsSync(p));
const procs = [], dirs = [];
function cleanup() { for (const p of procs) try { execSync(`taskkill /PID ${p.pid} /T /F`, { stdio: 'ignore' }); } catch {} for (const d of dirs) for (let i = 0; i < 4; i++) { try { rmSync(d, { recursive: true, force: true }); break; } catch { execSync('ping -n 2 127.0.0.1', { stdio: 'ignore' }); } } }
process.on('exit', cleanup);

async function launch(w, h, mobile) {
  const dir = mkdtempSync(path.join(tmpdir(), 'swarm-shot-')); dirs.push(dir);
  const child = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' }); procs.push(child);
  let port; for (let i = 0; i < 100 && !port; i++) { try { port = Number(readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]); } catch {} if (!port) await sleep(100); }
  let t; for (let i = 0; i < 50 && !t; i++) { try { t = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page'); } catch {} if (!t) await sleep(200); }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
  const ev = async (x) => (await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result?.result?.value;
  const api = {
    send, ev, goto: (u) => send('Page.navigate', { url: u }),
    waitFor: async (x, label, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(x)) return true; await sleep(150); } console.log('timeout waiting for', label); return false; },
    click: (txt, sel = 'button') => ev(`(()=>{const e=[...document.querySelectorAll('${sel}')].find(b=>b.textContent.includes(${JSON.stringify(txt)})&&!b.disabled);if(e){e.click();return true}return false})()`),
    shot: async (name, full = false) => { const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, ...(full ? { fromSurface: true } : {}) }); writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64')); console.log('saved', name); },
  };
  return api;
}


import { deflateSync } from 'node:zlib';
// Real PNG test input generated here (a deterministic gradient + rings), attached through the real file input.
function makePng(w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const d = Math.hypot(x - w / 2, y - h / 2), o = y * (w * 3 + 1) + 1 + x * 3; const r = 0.5 + 0.5 * Math.sin(d / 9); raw[o] = 40 + 200 * (x / w); raw[o + 1] = 60 + 150 * r; raw[o + 2] = 220 * (y / h); } }
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (b) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const pngPath = path.join(tmpdir(), 'swarm-shot-input.png'); writeFileSync(pngPath, makePng(512, 384));
const setPrompt = (p, t) => p.ev(`(()=>{const t=document.querySelector('textarea');const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;set.call(t,${JSON.stringify(t)});t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const clickLabel = (p, txt) => p.ev(`(()=>{const e=[...document.querySelectorAll('label')].find(l=>l.textContent.includes(${JSON.stringify(txt)}));const i=e&&e.querySelector('input');if(i&&!i.checked){i.click();return true}return !!i})()`);
const only = arg('only', '');
for (const [k, [w, h, m]] of Object.entries({ desktop: [1440, 900, false], phone: [390, 844, true] })) {
  if (only && only !== k) continue;
  const owner = await launch(w, h, m), prov = await launch(w, h, m);
  await prov.goto(URL_ + '/'); await prov.waitFor(`[...document.querySelectorAll('a')].some(a=>a.textContent.includes('Offer computing power'))`, 'offer');
  await prov.click('Offer computing power', 'a'); await prov.waitFor(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Make me available')&&!b.disabled)`, 'avail');
  await clickLabel(prov, 'Image filtering'); await clickLabel(prov, 'Matrix multiplication'); await clickLabel(prov, 'Monte Carlo');
  await sleep(600); await prov.shot(`v3-provider-consent-${k}.png`, true);
  await prov.click('Make me available'); await sleep(1500);
  await owner.goto(URL_ + '/'); await owner.waitFor(`!!document.querySelector('h1')`, 'landing'); await owner.click('Start a task');
  await owner.waitFor(`location.hash.startsWith('#/owner/')`, 'room'); await owner.waitFor(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Run job')&&!b.disabled)`, 'run');
  // image job: attach a real file, tick the explicit consent, run
  await owner.ev(`document.querySelector('.attach > summary').click()`);
  const { result: doc } = await owner.send('DOM.getDocument').then((r) => ({ result: r.result }));
  const q = await owner.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type=file]' });
  await owner.send('DOM.setFileInputFiles', { files: [pngPath], nodeId: q.result.nodeId });
  await owner.waitFor(`document.body.textContent.includes('Attached: image')`, 'upload'); await clickLabel(owner, 'I agree that this data');
  await setPrompt(owner, 'Apply edge detection to my image'); await sleep(500);
  await owner.shot(`v3-owner-composer-image-${k}.png`, true);
  await owner.click('Run job');
  await prov.waitFor(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Accept'))`, 'invite', 30000); await sleep(500);
  await prov.shot(`v3-invite-image-${k}.png`);
  await prov.click('Accept');
  await owner.waitFor(`document.body.textContent.includes('Job complete')`, 'image done', 120000); await sleep(1500);
  await owner.shot(`v3-owner-image-completed-${k}.png`); await owner.shot(`v3-owner-image-completed-${k}-full.png`, true);
  // matmul job (random matrices from the prompt): remove the image first so it is not attached
  await owner.click('Remove'); await sleep(300);
  await setPrompt(owner, 'Multiply two 96x96 matrices'); await owner.click('Run job');
  await prov.waitFor(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Accept'))`, 'invite2', 30000); await prov.click('Accept');
  await owner.waitFor(`/matmul/.test(document.body.textContent)&&document.body.textContent.includes('Download CSV')`, 'matmul done', 120000); await sleep(1500);
  await owner.shot(`v3-owner-matmul-${k}.png`); await owner.shot(`v3-owner-matmul-${k}-full.png`, true);
  cleanup(); procs.length = 0; dirs.length = 0;
}
console.log('done'); process.exit(0);
