// Force the in-app Visual effects level (BAD-683 levels) in a stopped app profile (BAD-677).
// Under Xvfb/llvmpipe, Auto resolves to Reduced (software rendering), so measuring Full needs the
// level stored as a user choice. Writes `prexu.visualEffects.v1` into every WebKit localStorage
// SQLite file under <root>, keeping the value encoding the file already uses. The app must not be
// running (WebKit keeps localStorage in memory and would overwrite the file).
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const KEY = 'prexu.visualEffects.v1';

function* walk(dir) {
  let names = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    const p = join(dir, n);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) yield* walk(p);
    else if (/localstorage/i.test(p) && /\.(sqlite3?|localstorage)$/i.test(n)) yield p;
  }
}

/** Returns the files written. Throws when no localStorage database holds app keys. */
export function setFxLevel(root, level, overrides = {}) {
  if (!['full', 'reduced'].includes(level)) throw new Error(`fx level: ${level}`);
  for (const [k, v] of Object.entries(overrides)) {
    if (!['animations', 'blur', 'backdrops'].includes(k) || typeof v !== 'boolean') throw new Error(`fx override: ${k}=${v}`);
  }
  const value = JSON.stringify({ level, overrides, autoReducedForChoppiness: false, userChose: true,
    noticeShown: true, lastGuess: null });
  const written = [];
  for (const file of walk(root)) {
    const db = new DatabaseSync(file);
    try {
      const has = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ItemTable'").get();
      if (!has) continue;
      const rows = db.prepare("SELECT key, typeof(value) AS t FROM ItemTable WHERE key LIKE 'prexu%' LIMIT 1").all();
      if (rows.length === 0) continue; // not the app's origin
      const blob = rows[0].t === 'blob';
      db.prepare('INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)')
        .run(KEY, blob ? Buffer.from(value, 'utf16le') : value);
      written.push(file);
    } finally { db.close(); }
  }
  if (written.length === 0) throw new Error(`no app localStorage database under ${root}`);
  return written;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [root, level] = process.argv.slice(2);
  console.log(setFxLevel(root, level).join('\n'));
}
