// Installed-app wake-inhibition acceptance on the disposable win11-test VM.
// Usage: node scripts/windows-wake/run.mjs CANDIDATE_DIR EVIDENCE_DIR
// PREXU_QA_PLEX_AUTH is protected environment input; never recorded in evidence.
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { pinCode } from '../real-journeys/native-contract.mjs';
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
const [candidateArg, outputArg] = process.argv.slice(2);
if (!candidateArg || !outputArg) throw new Error('Usage: run.mjs CANDIDATE_DIR EVIDENCE_DIR');
const candidate = resolve(candidateArg), output = resolve(outputArg);
const port = 19379;
const run = (cmd, args, o = {}) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 180000, ...o });
const ssh = command => run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'win11-test', command]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const token = process.env.PREXU_QA_PLEX_AUTH;
if (!token) throw new Error('QA credential missing');
if (existsSync(output) && readdirSync(output).length) throw new Error('Evidence directory must be empty');
mkdirSync(output, { recursive: true });
const installer = readdirSync(candidate).find(n => n.endsWith('x64-setup.exe'));
const expected = readFileSync(join(candidate, 'SHA256SUMS.txt'), 'utf8').split(/\r?\n/).find(l => l.endsWith(installer)).split(/\s+/)[0];
const actual = createHash('sha256').update(readFileSync(join(candidate, installer))).digest('hex');
if (actual !== expected.toLowerCase()) throw new Error('Installer checksum mismatch');
writeFileSync(join(output, 'BUILD.txt'), readFileSync(join(candidate, 'BUILD.txt')));
writeFileSync(join(output, 'installer-sha256.txt'), `${installer} ${actual}\n`);
const results = [];
const check = (name, pass) => { results.push({ name, pass }); console.log(`${name}: ${pass ? 'PASS' : 'FAIL'}`); if (!pass) throw new Error(name); };
let tunnel, browser, started = false, stage = 'scope', server, baseline;
let clientIdentifier = randomUUID();
const scratch = mkdtempSync(join(tmpdir(), 'prexu-wakewin-'));
async function plex(url, key = token) {
  const response = await fetch(url, { headers: { 'X-Plex-Token': key, 'X-Plex-Client-Identifier': clientIdentifier, Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`QA HTTP ${response.status}`);
  return response;
}
async function until(fn, timeout = 90000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await fn()) return; await sleep(300); }
  throw new Error('deadline');
}
async function connect() {
  await until(async () => {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 3000 }); return true; } catch { return false; }
  });
  let page;
  await until(() => (page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().includes('tauri.localhost'))));
  return page;
}
async function requestState(label, active) {
  let text;
  await until(() => {
    text = ssh('powercfg /requests');
    const display = text.match(/DISPLAY:([\s\S]*?)SYSTEM:/i)?.[1] || '';
    const system = text.match(/SYSTEM:([\s\S]*?)AWAYMODE:/i)?.[1] || '';
    return active ? /prexu\.exe/i.test(display) && /prexu\.exe/i.test(system) : !/prexu\.exe/i.test(text);
  }, 15000);
  writeFileSync(join(output, `${label}-powercfg.txt`), text);
  check(label, true);
}
async function click(page, name) {
  const button = page.getByRole('button', { name, exact: true });
  await button.waitFor({ state: 'attached', timeout: 60000 });
  await button.evaluate(el => el.click()); // auto-hidden chrome still uses the real click handler
}
async function play(page) {
  await page.evaluate(() => { history.pushState({}, '', '/item/2'); dispatchEvent(new PopStateEvent('popstate')); });
  await until(async () => await page.getByRole('button', { name: 'Play from Beginning', exact: true }).count() || await page.getByRole('button', { name: '▶ Play', exact: true }).count());
  await click(page, await page.getByRole('button', { name: 'Play from Beginning', exact: true }).count() ? 'Play from Beginning' : '▶ Play');
  await page.waitForFunction(() => Number(document.querySelector('[role="slider"][aria-label="Seek"]')?.getAttribute('aria-valuenow')) >= 2, null, { timeout: 90000 });
}
try {
  const resources = await (await plex('https://plex.tv/api/v2/resources?includeHttps=1')).json();
  const servers = resources.filter(r => r.provides.split(',').includes('server'));
  if (servers.length !== 1 || servers[0].name !== 'Prexu QA Test Server') throw new Error('QA account scope');
  for (const connection of servers[0].connections) {
    try {
      const key = servers[0].accessToken;
      const item = (await (await plex(`${connection.uri}/library/metadata/2`, key)).json()).MediaContainer.Metadata?.[0];
      if (item?.title === 'Prexu QA Pattern') { server = { uri: connection.uri, key }; baseline = { offset: item.viewOffset || 0, duration: item.duration, watched: Boolean(item.viewCount) }; break; }
    } catch { /* another QA-only address */ }
  }
  if (!server) throw new Error('QA server unavailable');
  const sessions = (await (await plex(`${server.uri}/status/sessions`, server.key)).json()).MediaContainer.Metadata || [];
  if (sessions.some(s => s.Player?.state !== 'stopped')) throw new Error('QA server occupied');
  stage = 'vm-start';
  if (!run('sudo', ['-n', 'win11-vm', 'status']).includes('state: shut off')) throw new Error('VM occupied');
  started = true;
  writeFileSync(join(output, 'hardware.txt'), run('sudo', ['-n', 'win11-vm', 'start'], { timeout: 600000 }));
  if (process.env.PREXU_WAKE_FIX_EXPIRED_ACCOUNT === '1') {
    stage = 'vm-desktop-repair';
    ssh('Set-LocalUser -Name baddong -PasswordNeverExpires $true; Restart-Computer -Force');
    await sleep(10000);
    await until(() => {
      try { return ssh('if (Get-Process explorer -ErrorAction SilentlyContinue) { "DESKTOP_READY" }').includes('DESKTOP_READY'); }
      catch { return false; }
    }, 120000);
    writeFileSync(join(output, 'temporary-desktop-repair.txt'), 'Existing test-account password expiry cleared temporarily; reboot restored Explorer. Required final reset discards this change.\n');
  }
  ssh('New-Item -ItemType Directory -Force C:\\Users\\baddong\\qa-wake | Out-Null');
  run('scp', ['-o', 'BatchMode=yes', join(candidate, installer), 'win11-test:C:/Users/baddong/qa-wake/setup.exe']);
  stage = 'install';
  const install = ssh(`$p=Start-Process -Wait -PassThru C:\\Users\\baddong\\qa-wake\\setup.exe -ArgumentList '/S'; if($p.ExitCode -ne 0){throw 'Installer failed'}; 'INSTALL_EXIT=0'; $k='HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments'; New-Item $k -Force | Out-Null; New-ItemProperty $k -Name Prexu.exe -Value '--remote-debugging-port=9222' -PropertyType String -Force | Out-Null`);
  writeFileSync(join(output, 'install.txt'), install);
  tunnel = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-N', '-L', `127.0.0.1:${port}:127.0.0.1:9222`, 'win11-test'], { stdio: 'ignore' });
  stage = 'desktop-launch';
  ssh('C:\\ProgramData\\EvalBuild\\gui-run.ps1 "$env:LOCALAPPDATA\\Prexu\\Prexu.exe"');
  let page = await connect();
  stage = 'qa-sign-in-button';
  await click(page, 'Sign in with Plex');
  // Capture the real Copy sign-in link action at the clipboard boundary.
  // Tauri's invoke property is immutable; no IPC or authentication is mocked.
  await page.evaluate(() => {
    navigator.clipboard.writeText = async text => { window.__wakePinUrl = text; };
  });
  stage = 'qa-pin-copy';
  await click(page, 'Copy sign-in link');
  let authUrl;
  await until(async () => (authUrl = await page.evaluate(() => window.__wakePinUrl)));
  const code = pinCode(authUrl);
  clientIdentifier = new URLSearchParams(new URL(authUrl).hash.slice(2)).get('clientID');
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(clientIdentifier || '')) throw new Error('PIN client');
  stage = 'qa-pin-link';
  const linked = await fetch('https://plex.tv/api/v2/pins/link', {
    method: 'PUT', headers: { 'X-Plex-Token': token, 'X-Plex-Product': 'Plex Web', 'X-Plex-Client-Identifier': clientIdentifier, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code }), signal: AbortSignal.timeout(30000),
  });
  if (!linked.ok) throw new Error('PIN link failed');
  authUrl = undefined;
  await page.evaluate(() => { delete window.__wakePinUrl; });
  stage = 'qa-server-ready';
  await until(async () => {
    const choice = page.getByRole('button').filter({ hasText: 'Prexu QA Test Server' });
    if (await choice.count()) await choice.first().click();
    return await page.getByText('Prexu QA Pattern', { exact: true }).count();
  });
  check('qa-pin-login', true);
  ssh('Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force');
  stage = 'playing';
  await play(page); await requestState(stage, true);
  ssh('C:\\ProgramData\\EvalBuild\\gui-screenshot.ps1 | Out-Null');
  run('scp', ['-o', 'BatchMode=yes', 'win11-test:C:/Users/baddong/screenshot.png', join(output, 'playing.png')]);
  stage = 'paused'; await click(page, 'Pause'); await requestState(stage, false);
  stage = 'resumed'; await click(page, 'Play'); await requestState(stage, true);
  stage = 'stopped'; await click(page, 'Stop'); await requestState(stage, false);
  stage = 'before-close'; await play(page); await requestState(stage, true);
  const close = join(scratch, 'close.ps1');
  writeFileSync(close, "$p=Get-Process prexu -ErrorAction Stop; $p.CloseMainWindow() | Out-Null; if(-not $p.WaitForExit(20000)){throw 'Prexu did not close'}\n");
  run('scp', ['-o', 'BatchMode=yes', close, 'win11-test:C:/Users/baddong/qa-wake/close.ps1']);
  ssh('C:\\ProgramData\\EvalBuild\\gui-run.ps1 powershell.exe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File C:\\Users\\baddong\\qa-wake\\close.ps1" -Wait -TimeoutSec 40');
  stage = 'closed'; await requestState(stage, false);
  const log = ssh('Get-Content "$env:LOCALAPPDATA\\com.prexu.client\\logs\\Prexu.log" | Select-String -SimpleMatch "[player:wake]" | ForEach-Object {$_.Line}');
  writeFileSync(join(output, 'wake.log'), log);
  await browser.close().catch(() => {}); browser = undefined;
  ssh('C:\\ProgramData\\EvalBuild\\gui-run.ps1 "$env:LOCALAPPDATA\\Prexu\\Prexu.exe"');
  page = await connect();
  stage = 'before-crash'; await play(page); await requestState(stage, true);
  ssh('Get-Process prexu -ErrorAction Stop | Stop-Process -Force');
  stage = 'crashed'; await requestState(stage, false);
} catch (error) {
  results.push({ name: stage, status: 'NOT_VERIFIED', errorType: error?.name || 'Error', deadline: error?.message === 'deadline' });
  try {
    const page = browser?.contexts().flatMap(c => c.pages()).find(p => p.url().includes('tauri.localhost'));
    if (page) writeFileSync(join(output, 'readiness.json'), JSON.stringify(await page.evaluate(() => ({
      signIn: [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Sign in with Plex'),
      waiting: document.body.textContent.includes('Waiting'),
      qaServer: document.body.textContent.includes('Prexu QA Test Server'),
      fixture: document.body.textContent.includes('Prexu QA Pattern'),
      pinCaptured: !!window.__wakePinUrl,
    })), null, 2));
  } catch { /* App may already have exited. */ }
  console.log(`${stage}: NOT_VERIFIED (see saved stage evidence)`);
} finally {
  await browser?.close().catch(() => {}); tunnel?.kill();
  rmSync(scratch, { recursive: true, force: true });
  if (started) {
    writeFileSync(join(output, 'reset.txt'), run('sudo', ['-n', 'win11-vm', 'reset'], { timeout: 360000 }));
    writeFileSync(join(output, 'final-status.txt'), run('sudo', ['-n', 'win11-vm', 'status']));
  }
  if (server && baseline && started) {
    try {
      const query = new URLSearchParams({ ratingKey: '2', key: '/library/metadata/2', state: 'stopped', time: String(baseline.offset), duration: String(baseline.duration), 'X-Plex-Client-Identifier': clientIdentifier });
      await plex(`${server.uri}/:/timeline?${query}`, server.key);
      await plex(`${server.uri}/:/${baseline.watched ? 'scrobble' : 'unscrobble'}?identifier=com.plexapp.plugins.library&key=2`, server.key);
      const item = (await (await plex(`${server.uri}/library/metadata/2`, server.key)).json()).MediaContainer.Metadata[0];
      check('service-state-restored', (item.viewOffset || 0) === baseline.offset && Boolean(item.viewCount) === baseline.watched);
    } catch { results.push({ name: 'service-state-restored', pass: false }); }
  }
  writeFileSync(join(output, 'results.json'), JSON.stringify(results, null, 2));
  process.exitCode = results.some(x => x.pass === false || x.status === 'NOT_VERIFIED') ? 1 : 0;
}
