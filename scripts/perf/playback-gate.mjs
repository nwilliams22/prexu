// Playback validity for the player-overlay scenario (BAD-800).
//
// The resource gate in sample.mjs only looks at the machine (PSI, steal, root alive). A player-overlay run
// whose video stalled or paused after the first Play click still passes it, and its CPU figure is an idle
// app, not playback: BAD-790's Full runs 2 and 3 sat paused at 0:06 for the whole window (plays 1, 0 mpv
// stats lines, ~15% CPU against ~176% in the run that played). The QA clips are ~14 s long, so a run that
// really plays for the sampling window restarts them many times (about 34 in a 600 s run).

const STATS_RE = /\[player:stats\] frame-drop-count=(\d+).*?render-ms-p50=([\d.]+) render-ms-p95=([\d.]+)/g;

// The app's own mpv render stats ([player:stats], logged every 5 s while a video is playing).
export function mpvStats(logText) {
  return [...logText.matchAll(STATS_RE)].map((m) => ({ drops: +m[1], p50: +m[2], p95: +m[3] }));
}

// Returns null when the run played, or the reason it is invalid. `plays` counts Play clicks including the
// first one; `samples` counts [player:stats] lines inside the sampling window.
export function playbackInvalidReason({ plays, samples }) {
  const why = [];
  if (!(samples > 0)) why.push(`no [player:stats] lines in the sampling window (mpv never rendered while sampled)`);
  if (!(plays > 1)) why.push(`playback was started ${plays ?? 0} time(s); the clip never ended and restarted, so it stalled or paused`);
  return why.length ? `playback: ${why.join('; ')}` : null;
}

// Last player-related log lines, for diagnosing a stalled run after its temp root is gone. Only [player:*]
// lines, and any token-looking query value is blanked even though the app already redacts them.
export function playerLogTail(logText, n = 80) {
  return logText.split('\n').filter((l) => l.includes('[player:')).slice(-n)
    .map((l) => l.replace(/([?&](?:X-Plex-Token|token|access_token)=)[^&\s"']+/gi, '$1<redacted>'));
}
