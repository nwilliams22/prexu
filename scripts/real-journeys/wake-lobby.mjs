/** Real host/guest UI lifecycle with one observable idle+suspend portal per app. */
export async function verifyWatchWake({ clients, observe, until, check, screenshot, createLobby, facts, setStage, add }) {
  const [host, guest] = clients.map(c => c.page);
  async function expect(name, expected) {
    setStage(name);
    await until(async () => (await Promise.all(clients.map(c => c.wakeState()))).every((s, i) => s.active === expected[i]));
    for (let i = 0; i < clients.length; i++) {
      const state = await clients[i].wakeState();
      check(state.events.every(e => e.active <= 1));
      facts.push({ stage: name, client: i, ...state });
    }
    add(name, 'PASS');
  }
  async function click(index, name) {
    await clients[index].revealControls();
    await clients[index].page.getByRole('button', { name }).click();
  }
  async function joined() {
    await createLobby();
    await expect('wake-watch-lobby-paused', [0, 0]);
    await guest.getByRole('button', { name: 'Join Session' }).click();
    await until(async () => (await observe(host)).playing && (await observe(guest)).playing);
    await expect('wake-watch-rejoined', [1, 1]);
  }
  await expect('wake-watch-playing', [1, 1]);
  await click(0, 'Pause');
  await until(async () => !(await observe(host)).playing && !(await observe(guest)).playing);
  await expect('wake-watch-host-paused', [0, 0]);
  await screenshot(0, 'wake-watch-host-paused');
  await click(1, 'Play');
  await expect('wake-watch-guest-resumed', [1, 1]);
  const before = await Promise.all(clients.map(c => c.wakeState()));
  await click(1, 'Forward 30 seconds');
  await until(async () => (await observe(host)).time > 30 && (await observe(guest)).time > 30);
  await expect('wake-watch-seek', [1, 1]);
  for (let i = 0; i < clients.length; i++) check((await clients[i].wakeState()).events.length === before[i].events.length);
  await click(1, 'Pause');
  await until(async () => !(await observe(host)).playing && !(await observe(guest)).playing);
  await expect('wake-watch-guest-paused', [0, 0]);
  await click(0, 'Play');
  await expect('wake-watch-host-resumed', [1, 1]);
  await click(0, 'Stop');
  await until(async () => !(await observe(host)).playing && !(await observe(guest)).playing);
  await expect('wake-watch-stop-session-teardown', [0, 0]);
  await screenshot(0, 'wake-watch-stopped');

  setStage('wake-watch-eof-session');
  for (const client of clients) await client.page.evaluate(async () => {
    window.wakeEofCount = 0;
    const { listen } = await import('/node_modules/@tauri-apps/api/event.js');
    await listen('player://eof', () => { window.wakeEofCount++; });
  });
  await joined();
  // Advance through real transport controls, then let both decoders reach EOF.
  while ((await observe(host)).time < 90) await click(0, 'Forward 30 seconds');
  await until(async () => !(await observe(host)).playing && !(await observe(guest)).playing);
  const eof = [];
  for (const client of clients) {
    const state = await observe(client.page);
    check(!state.error);
    eof.push(await client.page.evaluate(() => window.wakeEofCount));
  }
  // The first client's EOF can end the session before the second decoder EOF.
  check(eof.some(count => count > 0));
  facts.push({ stage: 'wake-watch-decoder-eof', counts: eof });
  await expect('wake-watch-natural-eof', [0, 0]);
  await screenshot(0, 'wake-watch-ended');
  await click(0, 'Stop');
  await expect('wake-watch-eof-player-teardown', [0, 0]);

  setStage('wake-watch-close-session');
  await joined();
  await screenshot(0, 'wake-watch-before-close');
  await clients[0].closeWindow();
  await until(async () => (await clients[0].wakeState()).events.some(e => e.action === 'app-exit'));
  // The guest can retain its request during the host's reconnect grace period.
  // Close it explicitly and assert both process-owned requests are gone.
  await clients[1].closeWindow();
  await until(async () => (await clients[1].wakeState()).events.some(e => e.action === 'app-exit'));
  await expect('wake-watch-normal-app-exit', [0, 0]);
}
