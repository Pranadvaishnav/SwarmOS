/**
 * Visual QA: real headless Chrome/Edge via CDP, driving the real UI against a running server + vite.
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
    shot: async (name, full = false, clip = null) => { const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, ...(full ? { fromSurface: true } : {}), ...(clip ? { clip } : {}) }); writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64')); console.log('saved', name); },
  };
  return api;
}

const sizes = { desktop: [1440, 900, false], phone: [390, 844, true] };
const only = arg('only', '');
for (const [k, [w, h, m]] of Object.entries(sizes)) {
  if (only && only !== k) continue;
  const owner = await launch(w, h, m), prov = await launch(w, h, m);
  if (arg('throttle', '')) await owner.send('Emulation.setCPUThrottlingRate', { rate: +arg('throttle') });
  await owner.goto(URL_ + '/'); await owner.waitFor(`!!document.querySelector('h1')`, 'landing'); await sleep(1500);
  await owner.shot(`v3-landing-${k}.png`);
  await owner.shot(`v3-landing-${k}-full.png`, true);
  // provider device (real browser)
  await prov.goto(URL_ + '/'); await prov.waitFor(`[...document.querySelectorAll('a')].some(a=>a.textContent.includes('Offer computing power'))`, 'offer link');
  await prov.click('Offer computing power', 'a'); await prov.waitFor(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Make me available')&&!b.disabled)`, 'make available');
  await sleep(500); await prov.shot(`v3-provider-${k}.png`);
  await prov.click('Make me available'); await sleep(2500); await prov.shot(`v3-provider-available-${k}.png`);
  // owner starts a task through the real UI
  await owner.click('Start a task'); await owner.waitFor(`location.hash.startsWith('#/owner/')`, 'owner room');
  await owner.waitFor(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Run job')&&!b.disabled)`, 'run job');
  await sleep(1500); await owner.shot(`v3-owner-idle-${k}.png`);
  await owner.ev(`(()=>{const t=document.querySelector('textarea');const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;set.call(t,'Render seahorse valley, 1080p, ice palette');t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await sleep(200); await owner.click('Run job');
  const seenInvite = await prov.waitFor(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Accept'))`, 'invitation sheet', 30000);
  await sleep(700); if (seenInvite) await prov.shot(`v3-invite-${k}.png`);
  await owner.shot(`v3-owner-recruiting-${k}.png`);
  await prov.click('Accept');
  let n = 0;
  for (let i = 0; i < 200; i++) {
    const t = await owner.ev(`document.querySelector('.strip')?.textContent ?? ''`);
    const m2 = /Tiles(\d+) \/ (\d+)/.exec(t);
    if (m2 && +m2[1] > 0 && +m2[1] < +m2[2] && n < 2) { await owner.shot(`v3-owner-running-${k}${n ? '-b' : ''}.png`); if (!n) { const rc = JSON.parse(await owner.ev(`(()=>{const r=document.querySelector('.stage').getBoundingClientRect();return JSON.stringify({x:r.x+r.width*0.3,y:r.y+r.height*0.15,width:r.width*0.45,height:r.height*0.55,scale:3})})()`)); await owner.shot(`v3-swarmlet-crop-${k}.png`, false, rc); } if (n) await prov.shot(`v3-worker-computing-${k}.png`); n++; await sleep(300); }
    if (/Job complete/.test(await owner.ev(`document.body.textContent`))) break;
    await sleep(120);
  }
  await owner.waitFor(`document.body.textContent.includes('Job complete')`, 'completion', 120000); await sleep(1500);
  // blank-tile check: count canvas pixels still at the untouched background colour
  console.log('BLANK-CHECK', k, await owner.ev(`(()=>{const c=document.querySelector('.canvas-wrap canvas');const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<d.length;i+=4)if(d[i]===10&&d[i+1]===12&&d[i+2]===15)n++;let z=0;for(let y=0;y<40;y++)for(let x=0;x<500;x++){const i=(y*c.width+x)*4;if(d[i]+d[i+1]+d[i+2]<12)z++}return n+' of '+(d.length/4)+' topleft-black '+z})()`));
  await owner.shot(`v3-owner-completed-${k}.png`); await owner.shot(`v3-owner-completed-${k}-full.png`, true);
  await prov.shot(`v3-worker-${k}.png`);
  cleanup(); procs.length = 0; dirs.length = 0;
}
console.log('done'); process.exit(0);
