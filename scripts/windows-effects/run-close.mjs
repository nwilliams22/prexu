// Visual effects check on the disposable win11-test VM (BAD-684; BAD-791 variant that closes the window from the desktop session and logs the result). QA evidence script, not product code.
// Installs a Windows candidate, seeds the QA Plex profile, drives Settings > Appearance > Visual effects
// through the installed WebView2 (CDP) and captures real desktop screenshots. Resets the VM at the end.
// Usage: node scripts/windows-effects/run-close.mjs CANDIDATE_DIR EVIDENCE_DIR   (PREXU_QA_PLEX_AUTH in env)
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';

const [candidateArg, outputArg] = process.argv.slice(2);
if (!candidateArg || !outputArg) throw new Error('Usage: run.mjs CANDIDATE_DIR EVIDENCE_DIR');
const candidate = resolve(candidateArg), output = resolve(outputArg);
const port = 19347;
const sshArgs = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'win11-test'];
const run = (cmd, args, o = {}) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 180_000, ...o });
const ssh = (c) => run('ssh', [...sshArgs, c]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const token = process.env.PREXU_QA_PLEX_AUTH;
if (!token) throw new Error('PREXU_QA_PLEX_AUTH is required');
if (existsSync(output) && readdirSync(output).length) throw new Error('Evidence directory must be empty');
mkdirSync(output, { recursive: true });
const installer = readdirSync(candidate).find(n => n.endsWith('x64-setup.exe'));
const expected = readFileSync(join(candidate, 'SHA256SUMS.txt'), 'utf8').split(/\r?\n/).find(l => l.endsWith(installer)).split(/\s+/)[0];
const actual = createHash('sha256').update(readFileSync(join(candidate, installer))).digest('hex');
if (actual !== expected.toLowerCase()) throw new Error('Installer checksum mismatch');
writeFileSync(join(output, 'BUILD.txt'), readFileSync(join(candidate, 'BUILD.txt')));
writeFileSync(join(output, 'installer-sha256.txt'), `${installer} ${actual} (matches SHA256SUMS.txt)\n`);

const results = [];
const check = (name, pass, detail) => { results.push({ name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(detail)}`); };
let tunnel, browser, started = false;
const scratch = mkdtempSync(join(tmpdir(), 'prexu-fxwin-'));
const fx = () => ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on').join(',');

async function connect() {
  tunnel = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-N', '-L', `127.0.0.1:${port}:127.0.0.1:9222`, 'win11-test'], { stdio: 'ignore' });
  const dl = Date.now() + 90_000; browser = undefined;
  while (!browser && Date.now() < dl) {
    if (tunnel.exitCode !== null) throw new Error('CDP tunnel failed');
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 3000 }); } catch { await sleep(500); }
  }
  if (!browser) throw new Error('WebView2 not ready');
  let page; const pd = Date.now() + 40_000;
  while (!page && Date.now() < pd) { page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().includes('tauri.localhost')); if (!page) await sleep(250); }
  if (!page) throw new Error('app page missing');
  return page;
}
const go = (page, path) => page.evaluate(p => { history.pushState({}, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
const state = (page) => page.evaluate(() => ({ fx: ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on').join(','), stored: JSON.parse(localStorage.getItem('prexu.visualEffects.v1') || 'null'), w: innerWidth, h: innerHeight, cores: navigator.hardwareConcurrency }));
const desk = async (name) => { ssh('C:\\ProgramData\\EvalBuild\\gui-screenshot.ps1 | Out-Null'); run('scp', ['-o', 'BatchMode=yes', 'win11-test:C:/Users/baddong/screenshot.png', join(output, `${name}.png`)]); };
const shot = async (page, name) => { await page.screenshot({ path: join(output, `${name}-page.png`) }); await desk(`${name}-desktop`); };
async function launchApp() {
  ssh('C:\\ProgramData\\EvalBuild\\gui-run.ps1 "$env:LOCALAPPDATA\\Prexu\\Prexu.exe"');
  return connect();
}
async function stopApp() {
  await browser?.close().catch(() => {}); tunnel?.kill(); tunnel = undefined;
  try {
    const ps = "$o='C:\\Users\\baddong\\close-result.txt'; $p=Get-Process prexu -ErrorAction SilentlyContinue; $h=($p|ForEach-Object{$_.MainWindowHandle}) -join ','; $ok=($p|ForEach-Object{$_.CloseMainWindow()}) -join ','; $d=Get-Date; while(((Get-Date)-$d).TotalSeconds -lt 20 -and (Get-Process prexu -ErrorAction SilentlyContinue)){Start-Sleep -Milliseconds 250}; ('HANDLES='+$h+' CLOSEMAIN='+$ok+' REMAINING='+(Get-Process prexu -ErrorAction SilentlyContinue|Measure-Object).Count+' SECS='+[int]((Get-Date)-$d).TotalSeconds) | Set-Content $o";
    const f = join(scratch, 'close.ps1'); writeFileSync(f, ps);
    run('scp', ['-o', 'BatchMode=yes', f, 'win11-test:C:/Users/baddong/qa-fx/close.ps1']);
    ssh('Remove-Item C:\\Users\\baddong\\close-result.txt -ErrorAction SilentlyContinue; C:\\ProgramData\\EvalBuild\\gui-run.ps1 powershell.exe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File C:\\Users\\baddong\\qa-fx\\close.ps1" -Wait -TimeoutSec 60');
    const r = ssh('Get-Content C:\\Users\\baddong\\close-result.txt');
    console.log('stopApp', r.trim()); writeFileSync(join(output, 'close-log.txt'), (existsSync(join(output,'close-log.txt'))?readFileSync(join(output,'close-log.txt'),'utf8'):'') + r);
  } catch (e) { console.log('close err', String(e)); }
  try { ssh('Get-Process prexu,msedgewebview2 -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 3; (Get-Process prexu -ErrorAction SilentlyContinue | Measure-Object).Count'); } catch {}
  await sleep(3000);
}
async function homeReady(page) { await page.getByText('Prexu QA Pattern', { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 90_000 }).catch(() => {}); await sleep(3000); }

try {
  const status = run('sudo', ['-n', 'win11-vm', 'status']);
  if (!status.includes('state: shut off')) throw new Error('VM is occupied; coordinate its owner');
  started = true;
  writeFileSync(join(output, 'hardware.txt'), run('sudo', ['-n', 'win11-vm', 'start'], { timeout: 600_000 }));
  ssh('New-Item -ItemType Directory -Force C:\\Users\\baddong\\qa-fx | Out-Null');
  run('scp', ['-o', 'BatchMode=yes', join(candidate, installer), 'win11-test:C:/Users/baddong/qa-fx/setup.exe']);
  const clientIdentifier = randomUUID();
  const r = await fetch('https://clients.plex.tv/api/v2/user', { headers: { 'X-Plex-Token': token, 'X-Plex-Client-Identifier': clientIdentifier, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`QA identity lookup failed: HTTP ${r.status}`);
  const user = await r.json();
  const store = join(scratch, 'secure-store.json');
  writeFileSync(store, JSON.stringify({ auth_data: { authToken: token, clientIdentifier }, active_user: { id: user.id, title: user.friendlyName || user.username, username: user.username, thumb: user.thumb || '', isAdmin: true, isHomeUser: false } }), { mode: 0o600 });
  ssh('New-Item -ItemType Directory -Force "$env:APPDATA\\com.prexu.client" | Out-Null');
  run('scp', ['-o', 'BatchMode=yes', store, 'win11-test:C:/Users/baddong/AppData/Roaming/com.prexu.client/secure-store.json']);
  rmSync(store);
  const install = ssh(`$p=Start-Process -Wait -PassThru C:\\Users\\baddong\\qa-fx\\setup.exe -ArgumentList '/S'; if($p.ExitCode -ne 0){throw "Installer exit $($p.ExitCode)"}; 'INSTALL_EXIT=0'; $k='HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments'; New-Item $k -Force | Out-Null; New-ItemProperty $k -Name Prexu.exe -Value '--remote-debugging-port=9222' -PropertyType String -Force | Out-Null`);
  writeFileSync(join(output, 'install.txt'), install);
  check('installs', install.includes('INSTALL_EXIT=0'), install.trim());

  let page = await launchApp();
  await homeReady(page);
  let s = await state(page);
  writeFileSync(join(output, 'first-launch-state.json'), JSON.stringify(s, null, 2));
  // First guess on a fresh profile: stored level must be Auto, guess recorded from hardware hints.
  await go(page, '/settings/appearance'); await sleep(2500);
  const help0 = await page.locator('#fx-level-help').innerText();
  const level0 = await page.locator('#fx-level input:checked').getAttribute('value');
  check('first-launch-auto', level0 === 'auto', { level: level0, fx: s.fx, help: help0, cores: s.cores });
  s = await state(page);
  check('first-guess-reduced-on-software-rendering', s.fx === 'off,off,off' && /no graphics acceleration|few processor cores|low memory/.test(help0), { fx: s.fx, help: help0 });
  await shot(page, 'win-1280x800-auto-first-guess-settings');

  // Manual Full: all on, message says it is the user's choice.
  await page.locator('#fx-level label', { hasText: 'Full' }).click(); await sleep(1500);
  s = await state(page);
  check('manual-full', s.fx === 'on,on,on' && s.stored?.level === 'full', { fx: s.fx, stored: s.stored });
  check('manual-full-help', (await page.locator('#fx-level-help').innerText()).includes('Full is your choice'), await page.locator('#fx-level-help').innerText());
  await shot(page, 'win-1280x800-full-settings');
  // Switches one by one while Full.
  for (const [i, id] of ['fx-animations', 'fx-blur', 'fx-backdrops'].entries()) {
    const box = page.locator(`#${id}`);
    await box.uncheck(); await sleep(600);
    const off = (await state(page)).fx.split(',');
    const want = ['on', 'on', 'on']; want[i] = 'off';
    check(`switch-${id}-off`, off.join(',') === want.join(','), { fx: off.join(',') });
    await box.check(); await sleep(600);
    check(`switch-${id}-on`, (await state(page)).fx === 'on,on,on', {});
  }
  // Screens in Full.
  const screens = async (level) => {
    await go(page, '/'); await homeReady(page); await shot(page, `win-1280x800-${level}-home`);
    await page.evaluate(() => { const b = [...document.querySelectorAll('nav[aria-label="Main navigation"] button[data-section-key]')].find(e => /movie/i.test(e.dataset.tip)) || document.querySelector('nav[aria-label="Main navigation"] button[data-section-key]'); b?.click(); });
    await page.waitForSelector('[data-grid-index]', { timeout: 60_000 }).catch(() => {}); await sleep(3000);
    await shot(page, `win-1280x800-${level}-library`);
    await go(page, '/item/17'); await page.getByText('Prexu QA Seasons').first().waitFor({ timeout: 60_000 }).catch(() => {}); await sleep(4000);
    await shot(page, `win-1280x800-${level}-detail`);
    const bf = await page.evaluate(() => [...document.querySelectorAll('*')].filter(e => { const c = getComputedStyle(e); return (c.backdropFilter && c.backdropFilter !== 'none') || (c.webkitBackdropFilter && c.webkitBackdropFilter !== 'none'); }).length);
    return bf;
  };
  const bfFull = await screens('full');
  // Manual Reduced.
  await go(page, '/settings/appearance'); await sleep(2000);
  await page.locator('#fx-level label', { hasText: 'Reduced' }).click(); await sleep(1500);
  s = await state(page);
  check('manual-reduced', s.fx === 'off,off,off' && s.stored?.level === 'reduced', { fx: s.fx, stored: s.stored });
  check('manual-reduced-help', (await page.locator('#fx-level-help').innerText()).includes('Reduced is your choice'), await page.locator('#fx-level-help').innerText());
  await shot(page, 'win-1280x800-reduced-settings');
  const bfReduced = await screens('reduced');
  check('reduced-has-no-backdrop-filter', bfReduced === 0, { fullElementsWithBackdropFilter: bfFull, reducedElementsWithBackdropFilter: bfReduced });

  // Persistence: choose Full manually, restart the real app twice, never overridden.
  await go(page, '/settings/appearance'); await sleep(1500);
  await page.locator('#fx-level label', { hasText: 'Full' }).click(); await sleep(Number(process.env.PREXU_FX_SETTLE||4000));
  check('full-click-landed-before-restart', (await state(page)).stored?.level === 'full', {});
  await stopApp();
  page = await launchApp(); await homeReady(page);
  s = await state(page);
  check('manual-full-survives-restart', s.fx === 'on,on,on' && s.stored?.level === 'full', { fx: s.fx, stored: s.stored });
  // Forced choppiness while manual Full must not change it (the in-use switch must not override a manual choice).
  await page.evaluate(async () => {
    const sc = document.scrollingElement; let run = true;
    const burn = () => { if (!run) return; const e = performance.now() + 70; while (performance.now() < e) {} sc.scrollTop = (sc.scrollTop + 40) % 1000; requestAnimationFrame(burn); };
    requestAnimationFrame(burn); await new Promise(r => setTimeout(r, 25_000)); run = false;
  });
  s = await state(page);
  check('manual-full-not-overridden-under-choppiness', s.fx === 'on,on,on' && s.stored?.level === 'full', { fx: s.fx, stored: s.stored });
  // Back to Auto, then reduced by hand and restart: Reduced persists.
  await go(page, '/settings/appearance'); await sleep(1500);
  await page.locator('#fx-level label', { hasText: 'Reduced' }).click(); await sleep(Number(process.env.PREXU_FX_SETTLE||4000));
  await stopApp();
  page = await launchApp(); await homeReady(page);
  s = await state(page);
  check('manual-reduced-survives-restart', s.fx === 'off,off,off' && s.stored?.level === 'reduced', { fx: s.fx, stored: s.stored });
  // Auto again: first guess is applied afresh and the in-use switch is Auto's alone.
  await go(page, '/settings/appearance'); await sleep(1500);
  await page.locator('#fx-level label', { hasText: 'Auto' }).click(); await sleep(1500);
  s = await state(page);
  check('back-to-auto', s.stored?.level === 'auto', { fx: s.fx, stored: s.stored });
  await shot(page, 'win-1280x800-back-to-auto-settings');
  // Log lines (redacted) for the record.
  const log = ssh('Get-Content "$env:LOCALAPPDATA\\com.prexu.client\\logs\\Prexu.log" | Select-String -SimpleMatch "ui:effects","system:hints" | ForEach-Object {$_.Line}');
  writeFileSync(join(output, 'effects-log.txt'), log.replace(/https?:\/\/\S+/g, '<url>').split('\n').filter(l => !/token/i.test(l)).join('\n'));
} catch (error) {
  check('run-completed', false, String(error));
  writeFileSync(join(output, 'failure.txt'), String(error));
} finally {
  await browser?.close().catch(() => {}); tunnel?.kill();
  rmSync(scratch, { recursive: true, force: true });
  writeFileSync(join(output, 'results.json'), JSON.stringify(results, null, 2));
  if (started) {
    writeFileSync(join(output, 'reset.txt'), run('sudo', ['-n', 'win11-vm', 'reset'], { timeout: 360_000 }));
    writeFileSync(join(output, 'final-status.txt'), run('sudo', ['-n', 'win11-vm', 'status']));
  }
  process.exitCode = results.some(x => !x.pass) ? 1 : 0;
}
