/** Disposable native guest controlled through a nonce-scoped, loopback-only driver. */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pinCode } from './native-contract.mjs';
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** PREXU_JOURNEY_LOBBY_SIZE: 1280x800 (default) or 1920x1080. */
export function screenSize() {
  const size = process.env.PREXU_JOURNEY_LOBBY_SIZE || '1280x800';
  if (!['1280x800', '1920x1080'].includes(size)) throw Error('PREXU_JOURNEY_LOBBY_SIZE');
  return size;
}
export function nativeClient(token, relayUrl) {
  const wakeMode = process.env.PREXU_JOURNEY_WATCH_WAKE === '1';
  const endpoint = `/__relay_guest/${randomBytes(24).toString('hex')}`;
  const commands = [], pending = new Map(), children = [];
  let nextId = 0, generation = 0, root, linked = false, openAttempted = false, linkStatus = 0, clientIdentifier, startup = {};
  const driver = `
void (async () => { if (window.__TAURI_INTERNALS__) {
 const endpoint = ${JSON.stringify(endpoint)};
 let phase = 'driver-loaded';
 const reportStartup = () => fetch(endpoint + '/startup', { method: 'POST', body: JSON.stringify({
  phase, signInVisible: [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Sign in with Plex'),
  waiting: document.body.textContent.includes('Waiting for you to sign in...'),
  retryVisible: [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Try Again'),
  browserFailed: document.body.textContent.includes('Could not open your browser.'),
 }) }).catch(() => {});
 await reportStartup();
 const startupTimer = setInterval(reportStartup, 1000);
 try {
 const { saveRelayUrl, getAuth, getServer } = await import('/src/services/storage/index.ts');
 const sleep = ms => new Promise(r => setTimeout(r, ms));
 phase = 'storage';
 await saveRelayUrl(${JSON.stringify(relayUrl)});
 if (!localStorage.getItem('relay-guest-login')) {
  const end = Date.now() + 90000;
  if (!(await getAuth())?.authToken) {
   const { clickSignIn } = await import('/scripts/real-journeys/driver-ui.js');
   phase = 'sign-in-button';
   await clickSignIn();
   phase = 'sign-in-clicked';
  }
  while (Date.now() < end) {
   const buttons = [...document.querySelectorAll('button')];
   if ((await getAuth())?.authToken) {
    const b = buttons.find(b => b.textContent.includes('Prexu QA Test Server')); if (b) b.click();
    if ((await getServer())?.name === 'Prexu QA Test Server') { localStorage.setItem('relay-guest-login','yes'); break; }
   }
   await sleep(200);
  }
 }
 phase = 'ready'; clearInterval(startupTimer); await reportStartup();
 await fetch(endpoint + '/ready', { method:'POST', body: JSON.stringify({ authenticated: Boolean((await getAuth())?.authToken), qaServer: (await getServer())?.name === 'Prexu QA Test Server' }) });
 while (true) {
  try {
   const command = await (await fetch(endpoint + '/poll')).json();
   if (command.id) {
    let result;
    try { result = { id: command.id, ok: true, value: await (0,eval)('(' + command.source + ')')(command.arg) }; }
    catch { result = { id: command.id, ok:false }; }
    await fetch(endpoint + '/result', { method:'POST', body:JSON.stringify(result) });
   }
  } catch { /* Reload shuts down this loop with its document. */ }
  await sleep(50);
 }
 } catch { phase = 'driver-error'; clearInterval(startupTimer); await reportStartup(); }
} })();
`;
  let authenticated = false;
  let displayNumber;
  const plugin = {
    name: 'isolated-real-relay-native-guest',
    transformIndexHtml() { return [{ tag:'script', attrs:{type:'module',src:`${endpoint}/driver.js`}, injectTo:'body' }]; },
    configureServer(vite) {
      vite.middlewares.use(async (req,res,next) => {
        if (!req.url?.startsWith(endpoint)) return next();
        try {
          if (req.url === `${endpoint}/driver.js` && req.method === 'GET') { res.setHeader('Content-Type','text/javascript'); res.end(driver); return; }
          if (req.url === `${endpoint}/poll` && req.method === 'GET') { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(commands.shift() || {})); return; }
          if (req.method !== 'POST') throw Error();
          let body=''; for await (const chunk of req) { body+=chunk; if(body.length>(req.url === `${endpoint}/result` ? 2097152 : 16384)) throw Error(); }
          if (req.url === `${endpoint}/open`) {
            openAttempted = true; if(linked) throw Error();
            const code=pinCode(body);
            clientIdentifier = new URLSearchParams(new URL(body).hash.slice(2)).get('clientID');
            if (!clientIdentifier || !/^[a-zA-Z0-9_-]{1,128}$/.test(clientIdentifier)) throw Error();
            const response=await fetch('https://plex.tv/api/v2/pins/link',{method:'PUT',headers:{Accept:'application/json','X-Plex-Token':token,'X-Plex-Client-Identifier':'prexu-relay-native-guest','X-Plex-Product':'Plex Web','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code}),redirect:'error',signal:AbortSignal.timeout(15000)});
            linkStatus=response.status; if(!response.ok) throw Error(); linked=true;
          } else if(req.url === `${endpoint}/startup`) {
            const data = JSON.parse(body);
            if (!['driver-loaded', 'storage', 'sign-in-button', 'sign-in-clicked', 'ready', 'driver-error'].includes(data.phase) ||
                ['signInVisible', 'waiting', 'retryVisible', 'browserFailed'].some(key => typeof data[key] !== 'boolean') ||
                Object.keys(data).length !== 5) throw Error();
            startup = data;
          } else if(req.url === `${endpoint}/ready`) {
            const data=JSON.parse(body); authenticated=linked && data.authenticated === true && data.qaServer === true; generation++;
          } else if(req.url === `${endpoint}/result`) {
            const result=JSON.parse(body); const callback=pending.get(result.id); if(callback) { pending.delete(result.id); callback(result); }
          } else throw Error();
          res.end('ok');
        } catch { res.statusCode=400; res.end('failed'); }
      });
    },
  };
  async function until(fn, timeout=60000) { const end=Date.now()+timeout; while(Date.now()<end) { if(await fn()) return; await sleep(100); } throw Error('native-client-deadline'); }
  async function evaluate(fn,arg) {
    const id=++nextId;
    return new Promise((ok,fail) => {
      const timer=setTimeout(()=>{pending.delete(id); const index=commands.findIndex(c=>c.id===id); if(index>=0) commands.splice(index,1); fail(Error('native-rpc-deadline'));},60000);
      pending.set(id,result=>{clearTimeout(timer); if(result.ok) ok(result.value); else fail(Error('native-rpc'));});
      commands.push({id,source:fn.toString(),arg});
    });
  }
  function locator(role, options={}) {
    const spec={role,name:options.name,pattern:null};
    const action=kind=>evaluate(({spec,kind})=>{
      const selector=spec.role==='button'?'button':spec.role==='heading'?'h1,h2,h3':`[role="${spec.role}"]`;
      const nodes=[...document.querySelectorAll(selector)].filter(e=> (!spec.name || [e.getAttribute('aria-label'),e.title,e.textContent.trim()].includes(spec.name)) && (!spec.pattern || new RegExp(spec.pattern).test(e.textContent.trim())));
      const visible=e=>e.getBoundingClientRect().width>0 && getComputedStyle(e).visibility!=='hidden' && getComputedStyle(e).display!=='none';
      if(kind==='click') { const node=nodes.find(visible); if(!node) throw Error(); node.click(); return; }
      if(kind==='detached') return nodes.length===0;
      return nodes.some(visible);
    },{spec,kind});
    return {
      filter({hasText}) { spec.pattern=hasText.source; return this; },
      isVisible:()=>action('visible'),
      async waitFor(options={}) { await until(()=>action(options.state==='detached'?'detached':'visible')); },
      async click() { await until(()=>action('visible')); await action('click'); },
    };
  }
  const page={evaluate,getByRole:locator,
    async goto(url) { const before=generation; await evaluate(url=>{setTimeout(()=>location.assign(new URL(url).pathname + new URL(url).search),100);},url); await until(()=>generation>before && authenticated); },
    async reload() { const before=generation; await evaluate(()=>{setTimeout(()=>location.reload(),100);}); await until(()=>generation>before && authenticated); },
  };
  return {plugin,page, clientIdentifier: () => clientIdentifier, diagnostics: () => ({openAttempted, linkStatus, linked, authenticated, generation, ...startup, processes: children.map(p => ({exitCode: p.exitCode, signalCode: p.signalCode}))}),
    async start(inviteLink) {
      root=await mkdtemp(`${tmpdir()}/prexu-relay-native-`); await mkdir(`${root}/bin`);
      await writeFile(`${root}/bin/xdg-open`, `#!/usr/bin/python3\nimport sys, urllib.request\ntry:\n r=urllib.request.Request('http://127.0.0.1:1420${endpoint}/open',data=sys.argv[1].encode(),method='POST')\n urllib.request.urlopen(r,timeout=20).read()\nexcept Exception:\n sys.exit(1)\n`,{mode:0o700});
      const displayFile=`${root}/display`; const display=await open(displayFile,'wx',0o600);
      const xvfb=spawn('Xvfb',['-displayfd','3','-screen','0',`${screenSize()}x24`,'-nolisten','tcp','-ac'],{detached:true,stdio:['ignore','ignore','ignore',display.fd]}); children.push(xvfb); xvfb.on('error',()=>{}); await display.close();
      let number; await until(async()=>{number=(await readFile(displayFile,'utf8')).trim();return /^\d+$/.test(number);},5000);
      displayNumber = number;
      const env={}; for(const key of ['PATH','LANG','LD_LIBRARY_PATH',...(process.env.PREXU_JOURNEY_PASS_ENV||'').split(',').filter(Boolean)]) if(process.env[key]) env[key]=process.env[key];
      Object.assign(env,{PATH:`${root}/bin:${env.PATH}`,HOME:root,XDG_CONFIG_HOME:`${root}/config`,XDG_DATA_HOME:`${root}/data`,XDG_CACHE_HOME:`${root}/cache`,XDG_RUNTIME_DIR:root,DISPLAY:`:${number}`,GDK_BACKEND:'x11',LIBGL_ALWAYS_SOFTWARE:'1'});
      const appArgs = [resolve(process.env.PREXU_JOURNEY_APP || 'src-tauri/target/debug/prexu'), ...(inviteLink ? [inviteLink] : [])];
      const app=spawn('dbus-run-session',['--', ...(wakeMode ? ['/usr/bin/python3', resolve('scripts/real-journeys/wake-portal.py'), `${root}/wake.json`] : []), ...appArgs],{env,detached:true,stdio:'ignore'});children.push(app);app.on('error',()=>{});
      await until(()=>authenticated,100000);
      if (screenSize() !== '1280x800') {
        // Fill the larger screen (no window manager under Xvfb).
        const xenv = { PATH: process.env.PATH, DISPLAY: `:${number}` };
        const [w, h] = screenSize().split('x');
        await until(() => {
          const id = spawnSync('xdotool', ['search', '--onlyvisible', '--name', '^Prexu$'], { env: xenv, encoding: 'utf8', timeout: 1000 }).stdout?.trim().split('\n').at(-1);
          return /^\d+$/.test(id || '') && spawnSync('xdotool', ['windowsize', id, w, h, 'windowmove', id, '0', '0'], { env: xenv, stdio: 'ignore', timeout: 1000 }).status === 0;
        }, 10000);
      }
    },
    async revealControls() {
      if (!displayNumber) throw Error("native-not-started");
      for (const [x, y] of [[640, 400], [650, 410]]) {
        const result = spawnSync("xdotool", ["mousemove", "--sync", String(x), String(y)], { env: { PATH: process.env.PATH, DISPLAY: `:${displayNumber}` }, stdio: "ignore" });
        if (result.status !== 0) throw Error("native-pointer");
        // Let WebKit observe each position instead of coalescing both moves
        // back to the previous coordinate, which the chrome guard ignores.
        await sleep(100);
      }
    },
    async pressKey(key) {
      if (!displayNumber) throw Error('native-not-started');
      const result = spawnSync('xdotool', ['key', key], { env: { PATH: process.env.PATH, DISPLAY: `:${displayNumber}` }, stdio: 'ignore', timeout: 3000 });
      if (result.status !== 0) throw Error('native-keyboard');
    },
    async clipboardText() {
      if (!displayNumber) throw Error("native-not-started");
      const result = spawnSync("/usr/bin/python3", ["-c", "import gi; gi.require_version('Gtk', '3.0'); from gi.repository import Gtk,Gdk; print(Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD).wait_for_text() or '', end='')"], {
        env: { PATH: process.env.PATH, DISPLAY: `:${displayNumber}` }, encoding: 'utf8', timeout: 5000,
      });
      if (result.status !== 0) throw Error("native-clipboard");
      return result.stdout;
    },
    async screenshot(path) {
      if (!displayNumber) throw Error("native-not-started");
      const result = spawnSync("import", ["-display", `:${displayNumber}`, "-window", "root", path], { stdio: "ignore" });
      if (result.status !== 0) throw Error("native-screenshot");
    },
    async wakeState() {
      if (!wakeMode || !root) throw Error('wake-not-started');
      return JSON.parse(await readFile(`${root}/wake.json`, 'utf8'));
    },
    async closeWindow() {
      if (!displayNumber) throw Error('native-not-started');
      const env = { PATH: process.env.PATH, DISPLAY: `:${displayNumber}` };
      const id = spawnSync('xdotool', ['search', '--onlyvisible', '--name', '^Prexu$'], { env, encoding: 'utf8', timeout: 1000 }).stdout?.trim().split('\n').at(-1);
      if (!/^\d+$/.test(id || '')) throw Error('native-window');
      if (spawnSync('/usr/bin/python3', [resolve('scripts/real-journeys/wake-close.py'), id], { env, timeout: 1000 }).status !== 0) throw Error('native-close');
    },
    async close() {
      let clean=true;
      for(const p of children.reverse()) {
        if(!p.pid) continue;
        try {process.kill(-p.pid,'SIGKILL');} catch(e) {if(e.code!=='ESRCH') clean=false;}
      }
      await Promise.all(children.map(p=>p.exitCode!==null || p.signalCode!==null?Promise.resolve():new Promise(ok=>{p.once('close',ok);setTimeout(ok,3000).unref();})));
      if(root) {spawnSync('fusermount3',['-u',`${root}/doc`],{stdio:'ignore'});await rm(root,{recursive:true,force:true,maxRetries:3});}
      if(!clean) throw Error('native-cleanup');
    },
  };
}
