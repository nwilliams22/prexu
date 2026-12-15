/**
 * Plex playback service — stream URL construction, decision logic,
 * and timeline reporting.
 */

import { getServerHeaders, timedFetch } from "./plex-api";
import { getClientIdentifier } from "./storage";
import { getDownloadItems } from "./storage/downloads";
import type { DownloadItem } from "../types/downloads";
import { createTauriLoaderClass } from "./tauri-loader";
import { getItemMetadata } from "./plex-library";
import { getLocalFilePath } from "./downloads";
import {
  setSelectedSubtitleStream,
  waitForDownloadedSubtitle,
} from "./subtitle-search";
import type {
  PlexMediaItem,
  PlexMovie,
  PlexEpisode,
  PlexMediaInfo,
  PlexMediaPart,
  PlexStream,
  PlexChapter,
  PlexMarker,
} from "../types/library";
import type { PlaybackPreferences } from "../types/preferences";
import { logger } from "./logger";

/**
 * Build hls.js config with a custom fetch-based loader.
 * The loader uses window.fetch (intercepted by Tauri's HTTP plugin)
 * which routes through Rust reqwest, bypassing CORS.
 */
export function buildHlsConfig(
  serverToken: string,
  extraConfig?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    loader: createTauriLoaderClass(serverToken),
    // Buffer tuning for smoother playback
    maxBufferLength: 60,           // buffer up to 60s ahead
    maxMaxBufferLength: 120,       // allow up to 120s in good conditions
    maxBufferSize: 60 * 1000000,   // 60MB buffer cap
    maxBufferHole: 0.5,            // tolerate 0.5s gaps
    lowLatencyMode: false,         // not live streaming, prioritize smoothness
    ...extraConfig,
  };
}

// ── Direct Play Detection ──

/** Baseline raw-file codecs; macOS WKWebView additions are gated below. */
const DIRECT_PLAY_CONTAINERS = ["mp4", "m4v", "mov"];
const DIRECT_PLAY_VIDEO_CODECS = ["h264", "avc1"];
const DIRECT_PLAY_AUDIO_CODECS = ["aac", "mp3", "flac", "opus"];

/**
 * Audio codecs that can be passed through (direct-streamed) in HLS/MPEGTS.
 * This is broader than direct play because HLS containers handle more codecs.
 */
const HLS_DIRECT_AUDIO_CODECS = ["aac", "mp3", "flac", "opus", "ac3", "eac3"];

/** Check if an audio codec can be direct-streamed in HLS (no transcoding needed) */
export function canDirectStreamAudio(audioCodec: string | undefined): boolean {
  if (!audioCodec) return false;
  return HLS_DIRECT_AUDIO_CODECS.includes(audioCodec.toLowerCase());
}

/** AV1 support varies by Mac hardware. A missing or failed probe is not support. */
async function supportsAv1(media: PlexMediaInfo): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!navigator.mediaCapabilities?.decodingInfo) return false;
    const video = media.Part?.[0]?.Stream?.find((stream) => stream.streamType === 1);
    const bitDepth = video?.bitDepth ?? 8;
    if (bitDepth !== 8 && bitDepth !== 10) return false;
    const frameRate = Number.parseFloat(media.videoFrameRate ?? "");
    const probe = navigator.mediaCapabilities.decodingInfo({
      type: "file",
      video: {
        contentType: `video/mp4; codecs="av01.0.08M.${bitDepth === 10 ? "10" : "08"}"`,
        width: video?.width ?? 1920,
        height: video?.height ?? 1080,
        bitrate: (video?.bitrate ?? media.bitrate) * 1000,
        framerate: frameRate > 0 ? frameRate : 30,
      },
    });
    // A stalled browser probe must not hold playback preparation indefinitely.
    return await Promise.race([
      probe.then((result) => result.supported),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(false), 1500);
      }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

// Metadata is server-supplied: allow only short codec/container labels in logs.
function diagnosticLabel(value: string | undefined): string {
  return value && /^[a-z0-9._-]{1,32}$/i.test(value) ? value.toLowerCase() : "unknown";
}

function diagnosticRatingKey(value: string | undefined): string | undefined {
  return value && /^\d{1,20}$/.test(value) ? value : undefined;
}

export async function canDirectPlay(media: PlexMediaInfo, ratingKey?: string): Promise<boolean> {
  const part = media.Part?.[0];
  if (!part) {
    logger.info("playback", "canDirectPlay", {
      ratingKey: diagnosticRatingKey(ratingKey), canDirectPlay: false, reason: "missing-part",
    });
    return false;
  }

  const containerOk = DIRECT_PLAY_CONTAINERS.includes(
    part.container.toLowerCase()
  );
  const isMac = typeof navigator !== "undefined" && navigator.userAgent.includes("Macintosh");
  const videoCodec = media.videoCodec.toLowerCase();
  const audioCodec = media.audioCodec.toLowerCase();
  const audioOk = DIRECT_PLAY_AUDIO_CODECS.includes(audioCodec) ||
    (isMac && ["ac3", "eac3"].includes(audioCodec));
  const videoOk = DIRECT_PLAY_VIDEO_CODECS.includes(videoCodec) ||
    (isMac && ["hevc", "hvc1", "hev1"].includes(videoCodec)) ||
    (isMac && containerOk && audioOk && ["av1", "av01"].includes(videoCodec) &&
      await supportsAv1(media));

  const result = containerOk && videoOk && audioOk;
  logger.info("playback", "canDirectPlay", {
    ratingKey: diagnosticRatingKey(ratingKey),
    canDirectPlay: result,
    platform: isMac ? "macos" : "baseline",
    container: diagnosticLabel(part.container),
    videoCodec: diagnosticLabel(videoCodec),
    audioCodec: diagnosticLabel(audioCodec),
    containerOk, videoOk, audioOk,
  });
  return result;
}

// ── URL Construction ──

export function buildDirectPlayUrl(
  serverUri: string,
  serverToken: string,
  partKey: string
): string {
  const params = new URLSearchParams({ "X-Plex-Token": serverToken });
  return `${serverUri}${partKey}?${params.toString()}`;
}

/** Quality preset -> transcode parameters */
export const QUALITY_PRESETS: Record<
  string,
  { resolution: string; bitrate: number }
> = {
  "1080p": { resolution: "1920x1080", bitrate: 20000 },
  "720p": { resolution: "1280x720", bitrate: 4000 },
  "480p": { resolution: "720x480", bitrate: 2000 },
};

export async function buildTranscodeUrl(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  options?: {
    offset?: number;
    audioStreamId?: number;
    subtitleStreamId?: number;
    quality?: string;
    subtitleSize?: number;
    audioBoost?: number;
    /** Audio codec of the selected stream — used to decide if audio can be direct-streamed */
    audioCodec?: string;
  }
): Promise<string> {
  const clientId = await getClientIdentifier();
  const sessionId = crypto.randomUUID();

  // "1080p" is a known literal key always present in QUALITY_PRESETS, so the
  // fallback is provably defined.
  const preset =
    QUALITY_PRESETS[options?.quality ?? "1080p"] ?? QUALITY_PRESETS["1080p"]!;

  // Only direct-stream audio if the codec is browser-compatible (e.g., AAC, MP3, AC3)
  // DTS, TrueHD, and other exotic codecs must be transcoded to AAC
  const allowDirectAudio = canDirectStreamAudio(options?.audioCodec) ? "1" : "0";
  logger.info("playback", "buildTranscodeUrl", {
    ratingKey: diagnosticRatingKey(ratingKey),
    audioCodec: diagnosticLabel(options?.audioCodec),
    audioStreamId: options?.audioStreamId,
    subtitleStreamId: options?.subtitleStreamId,
    directStream: true,
    directStreamAudio: allowDirectAudio === "1",
    resolution: preset.resolution,
    maxVideoBitrate: preset.bitrate,
  });

  const params = new URLSearchParams({
    hasMDE: "1",
    path: `/library/metadata/${ratingKey}`,
    mediaIndex: "0",
    partIndex: "0",
    protocol: "hls",
    fastSeek: "1",
    directPlay: "0",
    directStream: "1",
    directStreamAudio: allowDirectAudio,
    videoQuality: "100",
    videoResolution: preset.resolution,
    maxVideoBitrate: String(preset.bitrate),
    subtitleSize: String(options?.subtitleSize ?? 100),
    audioBoost: String(options?.audioBoost ?? 100),
    location: "lan",
    autoAdjustQuality: "0",
    directPlayAllowed: "1",
    "X-Plex-Session-Identifier": sessionId,
    session: sessionId,
    "X-Plex-Client-Identifier": clientId,
    "X-Plex-Product": "Prexu",
    "X-Plex-Platform": "Web",
    "X-Plex-Token": serverToken,
  });

  if (options?.offset !== undefined && options.offset > 0) {
    params.set("offset", String(Math.floor(options.offset)));
  }

  if (options?.audioStreamId !== undefined) {
    params.set("audioStreamID", String(options.audioStreamId));
  }

  if (options?.subtitleStreamId !== undefined) {
    params.set("subtitleStreamID", String(options.subtitleStreamId));
    params.set("subtitles", "burn");
  }

  // Client profile: tell Plex what we accept in HLS/MPEGTS
  // H264 + HEVC video, AAC/MP3 audio
  params.set(
    "X-Plex-Client-Profile-Extra",
    [
      "add-transcode-target(type=videoProfile&context=streaming&protocol=hls&container=mpegts&videoCodec=h264,hevc&audioCodec=aac,mp3,ac3,eac3)",
      "add-limitation(scope=videoCodec&scopeName=hevc&type=upperBound&name=video.bitDepth&value=10)",
    ].join("+")
  );

  const query = params.toString();
  await requestTranscodeDecision(serverUri, serverToken, query, ratingKey);
  return `${serverUri}/video/:/transcode/universal/start.m3u8?${query}`;
}

/**
 * Plex Media Server answers `start.m3u8` with HTTP 400 unless the same
 * session was first sent to `/decision` (BAD-690: 7 of 8 starts failed on the
 * QA server without it, 0 of 4 with it). Failure here is logged and not
 * fatal: the start request then fails or succeeds on its own and the player
 * reports that error.
 */
async function requestTranscodeDecision(
  serverUri: string,
  serverToken: string,
  query: string,
  ratingKey: string,
): Promise<void> {
  try {
    const headers = await getServerHeaders(serverToken);
    const response = await timedFetch(
      `${serverUri}/video/:/transcode/universal/decision?${query}`,
      { headers },
    );
    if (!response.ok) {
      logger.warn("playback", "transcodeDecision failed", {
        ratingKey: diagnosticRatingKey(ratingKey),
        status: response.status,
      });
      return;
    }
    const body = (await response.json().catch(() => null)) as {
      MediaContainer?: { generalDecisionCode?: number; transcodeDecisionCode?: number };
    } | null;
    logger.info("playback", "transcodeDecision", {
      ratingKey: diagnosticRatingKey(ratingKey),
      generalDecisionCode: body?.MediaContainer?.generalDecisionCode,
      transcodeDecisionCode: body?.MediaContainer?.transcodeDecisionCode,
    });
  } catch (err) {
    logger.warn("playback", "transcodeDecision error", {
      ratingKey: diagnosticRatingKey(ratingKey),
      error: err instanceof Error ? err.name : "unknown",
    });
  }
}

// ── Stream Categorization ──

export interface CategorizedStreams {
  video: PlexStream | null;
  audio: PlexStream[];
  subtitles: PlexStream[];
}

export function categorizeStreams(part: PlexMediaPart): CategorizedStreams {
  const streams = part.Stream ?? [];
  return {
    video: streams.find((s) => s.streamType === 1) ?? null,
    audio: streams.filter((s) => s.streamType === 2),
    subtitles: streams.filter((s) => s.streamType === 3),
  };
}

// ── Timeline Reporting ──

/**
 * Reports playback position to the Plex server.
 * This updates "Now Playing", watch history, and resume position.
 */
export async function reportTimeline(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  state: "playing" | "paused" | "stopped" | "buffering",
  timeMs: number,
  durationMs: number
): Promise<void> {
  logger.trace("playback", "reportTimeline", { state, timeMs: Math.round(timeMs) });
  const headers = await getServerHeaders(serverToken);
  const clientId = await getClientIdentifier();

  const params = new URLSearchParams({
    ratingKey,
    key: `/library/metadata/${ratingKey}`,
    state,
    time: String(Math.round(timeMs)),
    duration: String(Math.round(durationMs)),
    "X-Plex-Client-Identifier": clientId,
  });

  try {
    await timedFetch(`${serverUri}/:/timeline?${params.toString()}`, {
      headers,
    });
  } catch {
    // Timeline reporting is best-effort; don't break playback on failure
  }
}

/**
 * Final "stopped" timeline report on player exit.
 *
 * This report is what clears a stale resume point: the server only drops an
 * in-progress marker when it receives `state=stopped` with time < 60s. It
 * must go through the same GET/timedFetch path as the periodic reports —
 * sendBeacon issues a POST that `/:/timeline` does not accept, so the old
 * beacon-first implementation silently dropped every exit report and the
 * dashboard kept the previous resume offset. Player exit is an SPA route
 * change (the webview survives), so an awaited fetch is reliable here;
 * sendBeacon remains only as a long-shot fallback when fetch itself throws
 * (genuine page teardown).
 */
export async function reportTimelineBeacon(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  timeMs: number,
  durationMs: number
): Promise<void> {
  const clientId = await getClientIdentifier();

  // Token is sent via headers only — not in the query string.
  const params = new URLSearchParams({
    ratingKey,
    key: `/library/metadata/${ratingKey}`,
    state: "stopped",
    time: String(Math.round(timeMs)),
    duration: String(Math.round(durationMs)),
    "X-Plex-Client-Identifier": clientId,
  });

  const url = `${serverUri}/:/timeline?${params.toString()}`;
  logger.debug("playback", "final offset sent at stop", {
    ratingKey,
    timeMs: Math.round(timeMs),
  });
  logger.info("playback", "reportTimelineBeacon stopped", {
    ratingKey,
    timeMs: Math.round(timeMs),
  });

  // sendBeacon is intentionally absent: it issues a POST which /:/timeline
  // does not accept, so a beacon fallback would silently fail every time.
  // Player exit is an SPA route change (the webview survives), so an awaited
  // fetch with keepalive is reliable here.
  const headers = await getServerHeaders(serverToken);
  const response = await timedFetch(url, { headers, keepalive: true });

  // timedFetch resolves for ANY HTTP status — it only rejects on a
  // network-level failure (timeout/abort/DNS/etc). Without this check, a
  // non-2xx from PMS (auth hiccup, 5xx, ...) would still resolve here, the
  // caller's `.then()` would fire emitWatchStateChanged() as if the resume
  // offset was recorded, and the next Resume click would silently fall back
  // to whatever (stale) marker PMS already had — indistinguishable from the
  // PMS-ingestion race, but actually a client-side false positive (prexu-ix52).
  if (!response.ok) {
    throw new Error(
      `reportTimelineBeacon failed: ${response.status} ${response.statusText}`,
    );
  }
}

// ── Volume Persistence ──

const VOLUME_KEY = "prexu_volume";

export function getSavedVolume(): number {
  try {
    const raw = localStorage.getItem(VOLUME_KEY);
    if (raw !== null) {
      const vol = parseFloat(raw);
      if (!isNaN(vol) && vol >= 0 && vol <= 2) return vol;
    }
  } catch {
    // Ignore
  }
  return 1;
}

export function saveVolume(volume: number): void {
  try {
    localStorage.setItem(VOLUME_KEY, String(volume));
  } catch {
    // Ignore
  }
}

// ── Shared source preparation ──

export type SourceKind = "local" | "direct" | "transcode";

export interface PreparedSource {
  /** Resolved URL/path passed to the backend. Local URLs are raw file paths;
   *  callers that need an asset-protocol URL (HTML5) must wrap with convertFileSrc. */
  url: string;
  /** Fresh server metadata, or minimal saved download metadata when offline. */
  item: PlexMediaItem;
  /** Cast to movie | episode — non-null for those types. */
  playable: PlexMovie | PlexEpisode;
  /** First Media entry. */
  media: PlexMediaInfo;
  /** First Part of first Media. */
  part: PlexMediaPart;
  /** Resume position in milliseconds (override-aware). */
  viewOffset: number;
  /** Categorized audio + subtitle streams from the part. */
  categorized: ReturnType<typeof categorizeStreams>;
  /** Default audio stream selected by preference rules. */
  defaultAudio: PlexStream | undefined;
  /** Default subtitle stream selected by preference rules, or undefined when off. */
  defaultSub: PlexStream | undefined;
  /** Which source was chosen. */
  sourceKind: SourceKind;
  /** True when the URL is a raw local file path from getLocalFilePath. */
  isLocal: boolean;
  /** Preset the server transcode was requested at; undefined for local/direct. */
  transcodeQuality?: string;
}

export interface PrepareSourceArgs {
  server: { uri: string; accessToken: string };
  ratingKey: string;
  preferences: PlaybackPreferences;
  offsetOverride?: number | null;
  /** True when the previous direct-play attempt failed — forces transcode. */
  directPlayFailed?: boolean;
  /** True when the backend handles every codec natively (e.g. mpv) and the
   *  HTML5 canDirectPlay() codec whitelist should be bypassed. */
  skipCodecCheck?: boolean;
  /** Force a server transcode at this preset, skipping local files and direct
   *  play. Set by the CPU-starvation fallback (prexu-wl3b.19). */
  qualityOverride?: string;
}

/** Minimal offline metadata from the existing persisted download record.
 * Never reuse server URLs, part keys, external subtitles or server file paths.
 * The local player probes the file for its actual duration and tracks.
 */
function offlineMetadata(download: DownloadItem): PlexMediaItem {
  return {
    ratingKey: download.ratingKey,
    key: "",
    type: download.type,
    title: download.title,
    summary: "",
    thumb: "",
    art: "",
    addedAt: 0,
    updatedAt: 0,
    grandparentTitle: download.grandparentTitle ?? "",
    parentIndex: download.parentIndex ?? 0,
    index: download.index ?? 0,
    year: download.type === "movie" && /^\d{4}$/.test(download.subtitle)
      ? Number(download.subtitle) : undefined,
    Media: [{
      id: 0, duration: 0, bitrate: 0, videoResolution: "",
      videoCodec: "", audioCodec: "", audioChannels: 0,
      Part: [{ id: 0, key: "", duration: 0, file: "", size: download.fileSize,
        container: "" }],
    }],
  };
}

/**
 * Shared source-preparation helper used by both useNativePlayer and
 * useHtml5Player. Fetches metadata, picks streams, resolves the playback URL,
 * and returns a PreparedSource struct. The only backend-specific steps are:
 *  - useHtml5Player wraps the local url with convertFileSrc before use.
 *  - useNativePlayer passes skipCodecCheck: true so mpv isn't forced to
 *    transcode files it can decode natively.
 */
export async function prepareSource(args: PrepareSourceArgs): Promise<PreparedSource> {
  const { server, ratingKey, preferences: pb, offsetOverride, directPlayFailed = false, skipCodecCheck = false, qualityOverride } = args;

  logger.debug("player", "prepareSource", { ratingKey, directPlayFailed, skipCodecCheck });

  // Keep online startup concurrent and preserve fresh resume metadata. A
  // failed metadata request must not discard a verified local download.
  const [metadata, localPath] = await Promise.all([
    getItemMetadata<PlexMediaItem>(server.uri, server.accessToken, ratingKey)
      .then(item => ({ item }), error => ({ error })),
    getLocalFilePath(ratingKey).catch(() => null),
  ]);
  let item: PlexMediaItem;
  if ("item" in metadata) {
    item = metadata.item;
  } else {
    const download = (await getDownloadItems()).find(
      entry => entry.ratingKey === ratingKey && entry.status === "complete",
    );
    if (!download) throw metadata.error;
    if (!localPath) {
      throw new Error("Downloaded file is missing or unavailable. Download it again when the server is reachable.");
    }
    item = offlineMetadata(download);
    logger.info("player", "Using saved download metadata for offline playback", { ratingKey });
  }

  const playable = item as PlexMovie | PlexEpisode;
  const media = playable.Media?.[0];
  if (!media || !media.Part || media.Part.length === 0) {
    throw new Error("No playable media found");
  }
  const part = media.Part[0];
  if (!part) {
    throw new Error("No playable media found");
  }

  const categorized = categorizeStreams(part);

  let defaultAudio = pb.preferredAudioLanguage
    ? categorized.audio.find((s) => s.languageCode === pb.preferredAudioLanguage)
    : undefined;
  if (!defaultAudio) defaultAudio = categorized.audio.find((s) => s.selected);

  let defaultSub: PlexStream | undefined;
  if (pb.defaultSubtitles === "off") {
    defaultSub = undefined;
  } else if (pb.defaultSubtitles === "always" && pb.preferredSubtitleLanguage) {
    defaultSub =
      categorized.subtitles.find((s) => s.languageCode === pb.preferredSubtitleLanguage) ??
      categorized.subtitles[0];
  } else {
    defaultSub = categorized.subtitles.find((s) => s.selected);
  }

  const viewOffset = offsetOverride != null ? offsetOverride : (playable.viewOffset ?? 0);
  // Diagnostic for prexu-ix52: confirms the play path always reads the
  // FRESH online metadata fetched above (getItemMetadata), never a cached deck
  // entry — the resume offset a hardware run actually seeks to.
  logger.debug("playback", "offset used at play start", {
    ratingKey,
    viewOffset,
    source: offsetOverride != null ? "override" : "item" in metadata ? "fresh-metadata" : "download",
    serverViewOffset: playable.viewOffset ?? 0,
  });

  // Check for a locally downloaded file first. A quality override needs the
  // server, so it skips the local file.
  if (localPath && !qualityOverride) {
    logger.debug("player", "URL chosen: local file", { ratingKey });
    return {
      url: localPath,
      item,
      playable,
      media,
      part,
      viewOffset,
      categorized,
      defaultAudio,
      defaultSub,
      sourceKind: "local",
      isLocal: true,
    };
  }

  // Native playback and explicit original quality bypass the HTML5 gate.
  // Otherwise, BOTH "always" and "auto" require canDirectPlay()
  // to be true — otherwise the browser <video> element errors on the
  // incompatible file, the error handler flips directPlayFailedRef, and
  // the user sees a brief failure flash before the transcode retry. The
  // pre-extraction HTML5 logic enforced the same `&& canDirectPlay(media)`
  // guard outside the `shouldDirectPlay` boolean; preserve that here so
  // "always" remains a silent fall-through to transcode for incompatible
  // codecs on HTML5.
  const codecOk = skipCodecCheck || pb.quality === "original" || await canDirectPlay(media, ratingKey);
  const directPlayPossible =
    !directPlayFailed &&
    !qualityOverride &&
    (
      (pb.directPlayPreference === "always" && codecOk) ||
      (pb.directPlayPreference === "auto" && codecOk)
    );

  logger.info("playback", "sourceDecision", {
    ratingKey: diagnosticRatingKey(ratingKey),
    route: directPlayPossible ? "direct" : "transcode",
    reason: qualityOverride ? "starvation-quality-override"
      : directPlayFailed ? "previous-direct-play-failure"
      : pb.directPlayPreference === "never" ? "preference-never"
      : !codecOk ? "codec-gate-rejected"
      : skipCodecCheck ? "native-gate-bypass"
      : pb.quality === "original" ? "original-quality-bypass" : "codec-gate-passed",
    container: diagnosticLabel(part.container),
    videoCodec: diagnosticLabel(media.videoCodec),
    mediaAudioCodec: diagnosticLabel(media.audioCodec),
    selectedAudioCodec: diagnosticLabel(defaultAudio?.codec),
    selectedAudioStreamId: defaultAudio?.id,
    selectedAudioChannels: defaultAudio?.channels,
  });

  if (directPlayPossible) {
    const url = buildDirectPlayUrl(server.uri, server.accessToken, part.key);
    logger.debug("player", "URL chosen: direct play", {
      container: part.container,
      videoCodec: media.videoCodec,
      audioCodec: media.audioCodec,
    });
    return {
      url,
      item,
      playable,
      media,
      part,
      viewOffset,
      categorized,
      defaultAudio,
      defaultSub,
      sourceKind: "direct",
      isLocal: false,
    };
  }

  const url = await buildTranscodeUrl(server.uri, server.accessToken, ratingKey, {
    audioStreamId: defaultAudio?.id,
    subtitleStreamId: defaultSub?.id,
    quality: qualityOverride ?? pb.quality,
    subtitleSize: pb.subtitleSize,
    audioBoost: pb.audioBoost,
    audioCodec: defaultAudio?.codec ?? media.audioCodec,
  });
  // buildTranscodeUrl maps unknown keys ("original") to 1080p; report that.
  const requested = qualityOverride ?? pb.quality;
  const transcodeQuality = QUALITY_PRESETS[requested] ? requested : "1080p";
  return {
    url,
    item,
    playable,
    media,
    part,
    viewOffset,
    categorized,
    defaultAudio,
    defaultSub,
    sourceKind: "transcode",
    isLocal: false,
    transcodeQuality,
  };
}

/**
 * Derive the display title/subtitle pair from a PlexMediaItem.
 * Episodes → { title: showName, subtitle: "S01E02 — Episode Title" }
 * Movies → { title: movieTitle, subtitle: "Year" }
 * Others → { title: item.title, subtitle: "" }
 */
export function deriveDisplayTitles(item: PlexMediaItem): { title: string; subtitle: string } {
  if (item.type === "episode") {
    const ep = item as PlexEpisode;
    return {
      title: ep.grandparentTitle,
      subtitle: `S${String(ep.parentIndex).padStart(2, "0")}E${String(ep.index).padStart(2, "0")} — ${ep.title}`,
    };
  }
  if (item.type === "movie") {
    const movie = item as PlexMovie;
    return {
      title: movie.title,
      subtitle: movie.year ? String(movie.year) : "",
    };
  }
  return { title: item.title, subtitle: "" };
}

// ── Shared metadata application ──

/**
 * Setters that both HTML5 and native backends provide to receive metadata after
 * a successful prepareSource call. The native backend owns its own state vars
 * directly; the HTML5 backend routes through useStreamSelection.
 */
export interface PreparedMetadataSetters {
  setTitle: (v: string) => void;
  setSubtitle: (v: string) => void;
  setChapters: (v: PlexChapter[]) => void;
  setPreviewIndexPath?: (v: string | null) => void;
  setMarkers: (v: PlexMarker[]) => void;
  setItemType: (v: string) => void;
  setParentRatingKey: (v: string) => void;
  setAudioTracks: (v: PlexStream[]) => void;
  setSubtitleTracks: (v: PlexStream[]) => void;
  setSelectedAudioId: (v: number | null) => void;
  setSelectedSubtitleId: (v: number | null) => void;
  setIsLocalPlayback: (v: boolean) => void;
  setPartId: (v: number | undefined) => void;
}

/**
 * Apply metadata from a PreparedSource to both backends' state setters.
 *
 * Divergences handled:
 * - `skipCodecCheck` is a prepareSource INPUT not an output — both backends
 *   pass it at call time (native: true, html5: false). No difference here.
 * - The native backend additionally runs player_set_timeline_context after this
 *   function returns; that is backend-specific and stays in useNativePlayer.
 */
export function applyPreparedMetadata(
  prepared: PreparedSource,
  setters: PreparedMetadataSetters,
): void {
  const { title: t, subtitle: s } = deriveDisplayTitles(prepared.item);
  setters.setTitle(t);
  setters.setSubtitle(s);

  // `includeChapters=1` puts chapters on the item, not the part; older
  // responses put them on the part.
  setters.setChapters(prepared.item.Chapter ?? prepared.part.Chapter ?? []);
  setters.setPartId(prepared.part.id);
  setters.setPreviewIndexPath?.(
    !prepared.isLocal && prepared.part.indexes?.toLowerCase() === "sd" && prepared.part.id > 0
      ? `/library/parts/${prepared.part.id}/indexes/sd`
      : null,
  );
  setters.setMarkers(prepared.playable.Marker ?? []);
  setters.setItemType(prepared.item.type);
  setters.setParentRatingKey(
    prepared.item.type === "episode"
      ? (prepared.playable as PlexEpisode).parentRatingKey ?? ""
      : "",
  );

  setters.setAudioTracks(prepared.categorized.audio);
  setters.setSubtitleTracks(prepared.categorized.subtitles);
  setters.setSelectedAudioId(
    prepared.defaultAudio?.id ?? prepared.categorized.audio[0]?.id ?? null,
  );
  setters.setSelectedSubtitleId(prepared.defaultSub?.id ?? null);

  setters.setIsLocalPlayback(prepared.isLocal);
}

// ── Shared subtitle refresh after on-demand download ──

export interface RefreshSubsContext {
  server: { uri: string; accessToken: string };
  ratingKey: string;
  partIdRef: { current: number | undefined };
  /** Current generation counter — refresh is abandoned if it changes mid-flight. */
  initGenRef: { current: number };
  /** IDs of the subtitle tracks currently known. Used to detect the new one. */
  prevSubIds: number[];
  /**
   * Called with the updated track list once the new stream is detected.
   *
   * Divergence: the native backend must also sync subtitleTracksRef.current
   * before state update so selectSubtitleTrack resolves the external sub `key`
   * synchronously. Pass a callback that does both:
   *   (tracks) => { subtitleTracksRef.current = tracks; setSubtitleTracks(tracks); }
   */
  onTracksUpdated: (tracks: PlexStream[]) => void;
  /**
   * Called once tracks are updated and server persistence has been attempted.
   * HTML5 backend awaits this (HLS rebuild via selectSubtitleTrack).
   * Native backend is fire-and-forget (sync mpv invoke).
   */
  onSelectSubtitle: (streamId: number) => void | Promise<void>;
}

/**
 * Shared implementation of the on-demand subtitle refresh flow used by both
 * HTML5 and native backends.
 *
 * Flow:
 * 1. Poll waitForDownloadedSubtitle until a new stream appears (or timeout).
 * 2. Abandon if initGenRef.current changed (superseded by a new episode).
 * 3. Update subtitle tracks via onTracksUpdated.
 * 4. Persist the selected stream on the Plex server (best-effort).
 * 5. Call onSelectSubtitle(streamId) — backend decides how to activate it.
 */
export async function refreshDownloadedSubtitles(
  ctx: RefreshSubsContext,
): Promise<void> {
  const {
    server,
    ratingKey,
    partIdRef,
    initGenRef,
    prevSubIds,
    onTracksUpdated,
    onSelectSubtitle,
  } = ctx;
  const gen = initGenRef.current;

  const result = await waitForDownloadedSubtitle(
    server.uri,
    server.accessToken,
    ratingKey,
    partIdRef.current,
    prevSubIds,
  );

  if (gen !== initGenRef.current) {
    logger.debug("player", "refreshSubtitlesAfterDownload superseded", { gen });
    return;
  }
  if (!result) return;

  onTracksUpdated(result.tracks);

  if (partIdRef.current !== undefined) {
    try {
      await setSelectedSubtitleStream(
        server.uri,
        server.accessToken,
        partIdRef.current,
        result.added.id,
      );
    } catch (err) {
      logger.error("player", "persist downloaded subtitle failed", String(err));
    }
    if (gen !== initGenRef.current) {
      logger.debug("player", "refreshSubtitlesAfterDownload superseded", { gen });
      return;
    }
  }

  logger.info("player", "applying downloaded subtitle", { streamId: result.added.id });
  await onSelectSubtitle(result.added.id);
}
