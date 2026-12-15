import { logger } from "./logger";
import {
  canDirectPlay,
  buildDirectPlayUrl,
  buildTranscodeUrl,
  categorizeStreams,
  reportTimeline,
  reportTimelineBeacon,
  getSavedVolume,
  saveVolume,
  QUALITY_PRESETS,
  applyPreparedMetadata,
  refreshDownloadedSubtitles,
} from "./plex-playback";
import type { PreparedSource, PreparedMetadataSetters } from "./plex-playback";
import {
  createPlexMediaInfo,
  createPlexMediaPart,
  createPlexStream,
} from "../__tests__/mocks/plex-data";

// Mock Tauri log plugin so logger.trace doesn't hit real invoke
vi.mock("@tauri-apps/plugin-log", () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
}));

// Mock dependencies for async functions
vi.mock("./storage", () => ({
  getClientIdentifier: vi.fn().mockResolvedValue("test-client-id"),
}));

const mockWaitForDownloadedSubtitle = vi.fn();
const mockSetSelectedSubtitleStream = vi.fn();

vi.mock("./subtitle-search", () => ({
  waitForDownloadedSubtitle: (...args: unknown[]) =>
    mockWaitForDownloadedSubtitle(...args),
  setSelectedSubtitleStream: (...args: unknown[]) =>
    mockSetSelectedSubtitleStream(...args),
}));

const mockFetch = vi.fn().mockResolvedValue({ ok: true } as Response);
vi.stubGlobal("fetch", mockFetch);

vi.mock("./plex-api", () => ({
  getServerHeaders: vi.fn().mockResolvedValue({
    Accept: "application/json",
    "X-Plex-Token": "server-token",
    "X-Plex-Client-Identifier": "test-client-id",
  }),
  timedFetch: (...args: unknown[]) => mockFetch(...args),
}));

describe("plex-playback — pure functions", () => {
  it("does not log URL-shaped metadata or credentials in codec diagnostics", async () => {
    const info = vi.spyOn(logger, "info");
    const privateValue = "https://private.invalid/?X-Plex-Token=secret";
    const media = createPlexMediaInfo({
      videoCodec: privateValue, audioCodec: privateValue,
      Part: [createPlexMediaPart({ container: privateValue })],
    });
    await canDirectPlay(media, privateValue);
    await buildTranscodeUrl("https://private.invalid", "secret", privateValue, { audioCodec: privateValue });
    expect(info).toHaveBeenCalledWith("playback", "canDirectPlay", expect.objectContaining({
      container: "unknown", videoCodec: "unknown", audioCodec: "unknown", ratingKey: undefined,
    }));
    expect(JSON.stringify(info.mock.calls)).not.toContain("private.invalid");
    expect(JSON.stringify(info.mock.calls)).not.toContain("secret");
    info.mockRestore();
  });

  // ── canDirectPlay ──

  describe("canDirectPlay", () => {
    it("returns true for mp4 + h264 + aac", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h264",
        audioCodec: "aac",
        Part: [createPlexMediaPart({ container: "mp4" })],
      });
      expect(await canDirectPlay(media)).toBe(true);
    });

    it("returns true for m4v + h264 + aac", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h264",
        audioCodec: "aac",
        Part: [createPlexMediaPart({ container: "m4v" })],
      });
      expect(await canDirectPlay(media)).toBe(true);
    });

    it("returns true for mov + h264 + mp3", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h264",
        audioCodec: "mp3",
        Part: [createPlexMediaPart({ container: "mov" })],
      });
      expect(await canDirectPlay(media)).toBe(true);
    });

    it("returns true for mp4 + avc1 + aac", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "avc1",
        audioCodec: "aac",
        Part: [createPlexMediaPart({ container: "mp4" })],
      });
      expect(await canDirectPlay(media)).toBe(true);
    });

    it("returns true for mp4 + h264 + flac", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h264",
        audioCodec: "flac",
        Part: [createPlexMediaPart({ container: "mp4" })],
      });
      expect(await canDirectPlay(media)).toBe(true);
    });

    it("returns true for mp4 + h264 + opus", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h264",
        audioCodec: "opus",
        Part: [createPlexMediaPart({ container: "mp4" })],
      });
      expect(await canDirectPlay(media)).toBe(true);
    });

    it("returns false for mp4 + h264 + ac3 (not browser direct-playable)", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h264",
        audioCodec: "ac3",
        Part: [createPlexMediaPart({ container: "mp4" })],
      });
      expect(await canDirectPlay(media)).toBe(false);
    });

    it("returns false for mp4 + h264 + eac3 (not browser direct-playable)", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h264",
        audioCodec: "eac3",
        Part: [createPlexMediaPart({ container: "mp4" })],
      });
      expect(await canDirectPlay(media)).toBe(false);
    });

    it("returns false for mkv container", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h264",
        audioCodec: "aac",
        Part: [createPlexMediaPart({ container: "mkv" })],
      });
      expect(await canDirectPlay(media)).toBe(false);
    });

    it("returns false for avi container", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h264",
        audioCodec: "aac",
        Part: [createPlexMediaPart({ container: "avi" })],
      });
      expect(await canDirectPlay(media)).toBe(false);
    });

    it("returns false for hevc video codec", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "hevc",
        audioCodec: "aac",
        Part: [createPlexMediaPart({ container: "mp4" })],
      });
      expect(await canDirectPlay(media)).toBe(false);
    });

    it("returns false for h265 video codec", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h265",
        audioCodec: "aac",
        Part: [createPlexMediaPart({ container: "mp4" })],
      });
      expect(await canDirectPlay(media)).toBe(false);
    });

    it("returns false for dts audio codec", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h264",
        audioCodec: "dts",
        Part: [createPlexMediaPart({ container: "mp4" })],
      });
      expect(await canDirectPlay(media)).toBe(false);
    });

    it("returns false for truehd audio codec", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "h264",
        audioCodec: "truehd",
        Part: [createPlexMediaPart({ container: "mp4" })],
      });
      expect(await canDirectPlay(media)).toBe(false);
    });

    it("returns false when Part array is empty", async () => {
      const media = createPlexMediaInfo({ Part: [] });
      expect(await canDirectPlay(media)).toBe(false);
    });

    it("returns false when Part is undefined", async () => {
      const media = createPlexMediaInfo({ Part: undefined });
      expect(await canDirectPlay(media)).toBe(false);
    });

    it("handles case-insensitive codecs", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "H264",
        audioCodec: "AAC",
        Part: [createPlexMediaPart({ container: "MP4" })],
      });
      expect(await canDirectPlay(media)).toBe(true);
    });

    it("handles mixed-case codecs", async () => {
      const media = createPlexMediaInfo({
        videoCodec: "H264",
        audioCodec: "Aac",
        Part: [createPlexMediaPart({ container: "Mp4" })],
      });
      expect(await canDirectPlay(media)).toBe(true);
    });
  });

  // ── buildDirectPlayUrl ──

  describe("buildDirectPlayUrl", () => {
    it("constructs correct URL with token param", () => {
      const url = buildDirectPlayUrl(
        "https://192.168.1.100:32400",
        "my-token",
        "/library/parts/123/file.mp4"
      );
      expect(url).toBe(
        "https://192.168.1.100:32400/library/parts/123/file.mp4?X-Plex-Token=my-token"
      );
    });

    it("handles special characters in token", () => {
      const url = buildDirectPlayUrl(
        "https://server:32400",
        "token+with&special=chars",
        "/library/parts/1/file.mp4"
      );
      expect(url).toContain("X-Plex-Token=token%2Bwith%26special%3Dchars");
    });

    it("works with different server URIs", () => {
      const url = buildDirectPlayUrl(
        "http://localhost:32400",
        "test-token",
        "/library/parts/456/movie.mp4"
      );
      expect(url).toContain("http://localhost:32400/library/parts/456/movie.mp4");
      expect(url).toContain("X-Plex-Token=test-token");
    });
  });

  // ── categorizeStreams ──

  describe("categorizeStreams", () => {
    it("categorizes video, audio, and subtitle streams", () => {
      const part = createPlexMediaPart({
        Stream: [
          createPlexStream({ streamType: 1, codec: "h264", displayTitle: "1080p" }),
          createPlexStream({ streamType: 2, codec: "aac", displayTitle: "English AAC" }),
          createPlexStream({ streamType: 2, codec: "dts", displayTitle: "English DTS" }),
          createPlexStream({ streamType: 3, codec: "srt", displayTitle: "English SRT" }),
        ],
      });

      const result = categorizeStreams(part);

      expect(result.video).not.toBeNull();
      expect(result.video!.streamType).toBe(1);
      expect(result.audio).toHaveLength(2);
      expect(result.audio[0].streamType).toBe(2);
      expect(result.audio[1].streamType).toBe(2);
      expect(result.subtitles).toHaveLength(1);
      expect(result.subtitles[0].streamType).toBe(3);
    });

    it("returns null video when no video stream exists", () => {
      const part = createPlexMediaPart({
        Stream: [
          createPlexStream({ streamType: 2, codec: "aac" }),
        ],
      });

      const result = categorizeStreams(part);
      expect(result.video).toBeNull();
      expect(result.audio).toHaveLength(1);
      expect(result.subtitles).toHaveLength(0);
    });

    it("handles empty streams array", () => {
      const part = createPlexMediaPart({ Stream: [] });
      const result = categorizeStreams(part);
      expect(result.video).toBeNull();
      expect(result.audio).toHaveLength(0);
      expect(result.subtitles).toHaveLength(0);
    });

    it("handles undefined streams", () => {
      const part = createPlexMediaPart({ Stream: undefined });
      const result = categorizeStreams(part);
      expect(result.video).toBeNull();
      expect(result.audio).toHaveLength(0);
      expect(result.subtitles).toHaveLength(0);
    });

    it("picks the first video stream when multiple exist", () => {
      const part = createPlexMediaPart({
        Stream: [
          createPlexStream({ streamType: 1, codec: "h264", displayTitle: "1080p" }),
          createPlexStream({ streamType: 1, codec: "hevc", displayTitle: "4K" }),
        ],
      });

      const result = categorizeStreams(part);
      expect(result.video!.displayTitle).toBe("1080p");
    });
  });

  // ── getSavedVolume / saveVolume ──

  describe("getSavedVolume / saveVolume", () => {
    beforeEach(() => {
      localStorage.clear();
    });

    it("returns 1 when no stored value", () => {
      expect(getSavedVolume()).toBe(1);
    });

    it("returns stored value when valid", () => {
      localStorage.setItem("prexu_volume", "0.5");
      expect(getSavedVolume()).toBe(0.5);
    });

    it("returns stored value at boundaries", () => {
      localStorage.setItem("prexu_volume", "0");
      expect(getSavedVolume()).toBe(0);

      localStorage.setItem("prexu_volume", "1");
      expect(getSavedVolume()).toBe(1);
    });

    it("returns 1 for invalid (NaN) value", () => {
      localStorage.setItem("prexu_volume", "not-a-number");
      expect(getSavedVolume()).toBe(1);
    });

    it("returns valid in-range values up to 2", () => {
      localStorage.setItem("prexu_volume", "1.5");
      expect(getSavedVolume()).toBe(1.5);
    });

    it("returns 1 for out-of-range values", () => {
      localStorage.setItem("prexu_volume", "2.5");
      expect(getSavedVolume()).toBe(1);

      localStorage.setItem("prexu_volume", "-0.5");
      expect(getSavedVolume()).toBe(1);
    });

    it("saveVolume stores to localStorage", () => {
      saveVolume(0.75);
      expect(localStorage.getItem("prexu_volume")).toBe("0.75");
    });

    it("round-trips through save and get", () => {
      saveVolume(0.33);
      expect(getSavedVolume()).toBe(0.33);
    });
  });

  // ── QUALITY_PRESETS ──

  describe("QUALITY_PRESETS", () => {
    it("has 1080p preset", () => {
      expect(QUALITY_PRESETS["1080p"]).toEqual({
        resolution: "1920x1080",
        bitrate: 20000,
      });
    });

    it("has 720p preset", () => {
      expect(QUALITY_PRESETS["720p"]).toEqual({
        resolution: "1280x720",
        bitrate: 4000,
      });
    });

    it("has 480p preset", () => {
      expect(QUALITY_PRESETS["480p"]).toEqual({
        resolution: "720x480",
        bitrate: 2000,
      });
    });
  });
});

// ── Async functions (require mocked fetch / storage) ──

describe("plex-playback — async functions", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({ ok: true } as Response);
  });

  // ── buildTranscodeUrl ──

  describe("buildTranscodeUrl", () => {
    it("builds a transcode URL with default options", async () => {
      const url = await buildTranscodeUrl(
        "https://server:32400",
        "my-token",
        "12345"
      );

      expect(url).toContain("https://server:32400/video/:/transcode/universal/start.m3u8?");
      const parsed = new URL(url);
      expect(parsed.searchParams.get("path")).toBe("/library/metadata/12345");
      expect(parsed.searchParams.get("protocol")).toBe("hls");
      expect(parsed.searchParams.get("videoResolution")).toBe("1920x1080");
      expect(parsed.searchParams.get("maxVideoBitrate")).toBe("20000");
      expect(parsed.searchParams.get("X-Plex-Token")).toBe("my-token");
      expect(parsed.searchParams.get("X-Plex-Client-Identifier")).toBe("test-client-id");
    });

    it("sends the same session to /decision before returning start.m3u8 (BAD-690)", async () => {
      const url = await buildTranscodeUrl("https://server:32400", "my-token", "12345");
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const decisionUrl = String(mockFetch.mock.calls[0]![0]);
      expect(decisionUrl).toContain("https://server:32400/video/:/transcode/universal/decision?");
      expect(new URL(decisionUrl).search).toBe(new URL(url).search);
    });

    it("still returns the start URL when /decision fails", async () => {
      mockFetch.mockRejectedValueOnce(new Error("network down"));
      const url = await buildTranscodeUrl("https://server:32400", "my-token", "12345");
      expect(url).toContain("/video/:/transcode/universal/start.m3u8?");
      mockFetch.mockResolvedValueOnce({ ok: false, status: 400 } as Response);
      const url2 = await buildTranscodeUrl("https://server:32400", "my-token", "12345");
      expect(url2).toContain("/video/:/transcode/universal/start.m3u8?");
    });

    it("applies quality preset", async () => {
      const url = await buildTranscodeUrl(
        "https://server:32400",
        "token",
        "1",
        { quality: "720p" }
      );

      const parsed = new URL(url);
      expect(parsed.searchParams.get("videoResolution")).toBe("1280x720");
      expect(parsed.searchParams.get("maxVideoBitrate")).toBe("4000");
    });

    it("sets offset when provided", async () => {
      const url = await buildTranscodeUrl(
        "https://server:32400",
        "token",
        "1",
        { offset: 30000 }
      );

      const parsed = new URL(url);
      expect(parsed.searchParams.get("offset")).toBe("30000");
    });

    it("does not set offset when 0", async () => {
      const url = await buildTranscodeUrl(
        "https://server:32400",
        "token",
        "1",
        { offset: 0 }
      );

      const parsed = new URL(url);
      expect(parsed.searchParams.has("offset")).toBe(false);
    });

    it("sets audio stream ID", async () => {
      const url = await buildTranscodeUrl(
        "https://server:32400",
        "token",
        "1",
        { audioStreamId: 42 }
      );

      const parsed = new URL(url);
      expect(parsed.searchParams.get("audioStreamID")).toBe("42");
    });

    it("sets subtitle stream ID and burn subtitles", async () => {
      const url = await buildTranscodeUrl(
        "https://server:32400",
        "token",
        "1",
        { subtitleStreamId: 99 }
      );

      const parsed = new URL(url);
      expect(parsed.searchParams.get("subtitleStreamID")).toBe("99");
      expect(parsed.searchParams.get("subtitles")).toBe("burn");
    });

    it("omits subtitles param when no subtitle stream", async () => {
      const url = await buildTranscodeUrl(
        "https://server:32400",
        "token",
        "1"
      );

      const parsed = new URL(url);
      expect(parsed.searchParams.get("subtitles")).toBeNull();
    });

    it("applies custom subtitle size and audio boost", async () => {
      const url = await buildTranscodeUrl(
        "https://server:32400",
        "token",
        "1",
        { subtitleSize: 150, audioBoost: 200 }
      );

      const parsed = new URL(url);
      expect(parsed.searchParams.get("subtitleSize")).toBe("150");
      expect(parsed.searchParams.get("audioBoost")).toBe("200");
    });
  });

  // ── reportTimeline ──

  describe("reportTimeline", () => {
    it("makes GET request with correct params", async () => {
      await reportTimeline(
        "https://server:32400",
        "my-token",
        "12345",
        "playing",
        60000,
        7200000
      );

      expect(mockFetch).toHaveBeenCalledOnce();
      const [url] = mockFetch.mock.calls[0];
      expect(url).toContain("https://server:32400/:/timeline?");
      expect(url).toContain("ratingKey=12345");
      expect(url).toContain("state=playing");
      expect(url).toContain("time=60000");
      expect(url).toContain("duration=7200000");
    });

    it("does not throw on fetch failure (best-effort)", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Network error"));

      // Should not throw
      await reportTimeline(
        "https://server:32400",
        "token",
        "1",
        "stopped",
        0,
        0
      );
    });
  });

  // ── reportTimelineBeacon ──

  describe("reportTimelineBeacon", () => {
    it("reports stopped via GET fetch with token in headers, not URL", async () => {
      await reportTimelineBeacon(
        "https://server:32400",
        "my-token",
        "12345",
        30000,
        7200000
      );

      expect(mockFetch).toHaveBeenCalledOnce();
      const [url, opts] = mockFetch.mock.calls[0];
      expect(url).toContain("https://server:32400/:/timeline?");
      expect(url).toContain("state=stopped");
      expect(url).toContain("ratingKey=12345");
      expect(url).toContain("time=30000");
      // Token must NOT appear in the query string
      expect(url).not.toContain("X-Plex-Token");
      // Token must appear in the request headers (via getServerHeaders)
      expect(opts?.headers).toBeDefined();
      expect((opts?.headers as Record<string, string>)["X-Plex-Token"]).toBe("server-token");
    });

    it("does not call sendBeacon — fetch is authoritative (sendBeacon POST is rejected by /:/timeline)", async () => {
      const mockBeacon = vi.fn<(url: string, data?: BodyInit | null) => boolean>(() => true);
      Object.defineProperty(navigator, "sendBeacon", {
        value: mockBeacon,
        writable: true,
      });

      await reportTimelineBeacon(
        "https://server:32400",
        "my-token",
        "12345",
        30000,
        7200000,
      );

      expect(mockBeacon).not.toHaveBeenCalled();
    });

    it("propagates fetch errors (no silent swallow)", async () => {
      mockFetch.mockRejectedValueOnce(new Error("network gone"));

      await expect(
        reportTimelineBeacon(
          "https://server:32400",
          "my-token",
          "12345",
          0,
          0,
        ),
      ).rejects.toThrow("network gone");
    });

    // prexu-ix52: timedFetch resolves for ANY HTTP status (it only rejects on
    // a network-level failure) — reportTimelineBeacon must check response.ok
    // itself, or a non-2xx from PMS would look identical to a successful
    // write to the caller's `.then()`, which then broadcasts
    // emitWatchStateChanged() as if the resume offset had actually landed.
    it("throws when PMS responds with a non-2xx status (write not verified)", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
      } as Response);

      await expect(
        reportTimelineBeacon(
          "https://server:32400",
          "my-token",
          "12345",
          188_000,
          1_244_000,
        ),
      ).rejects.toThrow(/500/);
    });

    it("resolves when PMS responds ok", async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200 } as Response);

      await expect(
        reportTimelineBeacon(
          "https://server:32400",
          "my-token",
          "12345",
          188_000,
          1_244_000,
        ),
      ).resolves.toBeUndefined();
    });
  });
});

// ── applyPreparedMetadata (prexu-bgz.31) ──

/**
 * Factory for a minimal PreparedSource sufficient for applyPreparedMetadata.
 * Covers both backends: the divergence (skipCodecCheck) is a prepareSource
 * INPUT and does not appear in the PreparedSource struct at all.
 */
function makePreparedSource(overrides: Partial<PreparedSource> = {}): PreparedSource {
  return {
    url: "https://server/index.m3u8",
    item: {
      type: "movie",
      title: "Test Movie",
      ratingKey: "100",
      key: "/library/metadata/100",
      thumb: "",
      art: "",
      addedAt: 0,
      updatedAt: 0,
    },
    playable: {
      type: "movie",
      title: "Test Movie",
      ratingKey: "100",
      key: "/library/metadata/100",
      thumb: "",
      art: "",
      addedAt: 0,
      updatedAt: 0,
      Marker: [{ id: 1, type: "intro", startTimeOffset: 0, endTimeOffset: 90000, final: false }],
      Media: [],
    },
    media: createPlexMediaInfo({ videoCodec: "h264", audioCodec: "aac" }),
    part: createPlexMediaPart({
      id: 42,
      Chapter: [{ id: 1, tag: "Chapter 1", startTimeOffset: 0, endTimeOffset: 60000, index: 1 }],
    }),
    viewOffset: 0,
    categorized: {
      video: null,
      audio: [createPlexStream({ streamType: 2, id: 10, languageCode: "eng" })],
      subtitles: [createPlexStream({ streamType: 3, id: 20, languageCode: "eng" })],
    },
    defaultAudio: createPlexStream({ streamType: 2, id: 10, languageCode: "eng" }),
    defaultSub: createPlexStream({ streamType: 3, id: 20, languageCode: "eng" }),
    sourceKind: "transcode",
    isLocal: false,
    ...overrides,
  } as unknown as PreparedSource;
}

function makeSetters(): PreparedMetadataSetters & Record<string, ReturnType<typeof vi.fn>> {
  return {
    setTitle: vi.fn(),
    setSubtitle: vi.fn(),
    setChapters: vi.fn(),
    setPreviewIndexPath: vi.fn(),
    setMarkers: vi.fn(),
    setItemType: vi.fn(),
    setParentRatingKey: vi.fn(),
    setAudioTracks: vi.fn(),
    setSubtitleTracks: vi.fn(),
    setSelectedAudioId: vi.fn(),
    setSelectedSubtitleId: vi.fn(),
    setIsLocalPlayback: vi.fn(),
    setPartId: vi.fn(),
  };
}

describe("applyPreparedMetadata (prexu-bgz.31)", () => {
  it("exposes only the selected online part's available index", () => {
    const prepared = makePreparedSource();
    prepared.part.indexes = "sd";
    prepared.part.id = 42;
    const setters = makeSetters();
    applyPreparedMetadata(prepared, setters);
    expect(setters.setPreviewIndexPath).toHaveBeenLastCalledWith("/library/parts/42/indexes/sd");
    prepared.isLocal = true;
    applyPreparedMetadata(prepared, setters);
    expect(setters.setPreviewIndexPath).toHaveBeenLastCalledWith(null);
    prepared.isLocal = false;
    delete prepared.part.indexes;
    applyPreparedMetadata(prepared, setters);
    expect(setters.setPreviewIndexPath).toHaveBeenLastCalledWith(null);
  });

  it("sets title/subtitle for a movie", () => {
    const prepared = makePreparedSource({
      item: {
        type: "movie",
        title: "Inception",
        year: 2010,
        ratingKey: "1",
        key: "/library/metadata/1",
        thumb: "",
        art: "",
        addedAt: 0,
        updatedAt: 0,
      } as unknown as PreparedSource["item"],
      playable: {
        type: "movie",
        title: "Inception",
        year: 2010,
        ratingKey: "1",
        key: "/library/metadata/1",
        thumb: "",
        art: "",
        addedAt: 0,
        updatedAt: 0,
        Marker: [],
        Media: [],
      } as unknown as PreparedSource["playable"],
    });
    const setters = makeSetters();
    applyPreparedMetadata(prepared, setters);
    expect(setters.setTitle).toHaveBeenCalledWith("Inception");
    expect(setters.setSubtitle).toHaveBeenCalledWith("2010");
    expect(setters.setItemType).toHaveBeenCalledWith("movie");
    expect(setters.setParentRatingKey).toHaveBeenCalledWith("");
  });

  it("sets title/subtitle for an episode", () => {
    const prepared = makePreparedSource({
      item: {
        type: "episode",
        title: "Pilot",
        ratingKey: "2",
        key: "/library/metadata/2",
        thumb: "",
        art: "",
        addedAt: 0,
        updatedAt: 0,
        grandparentTitle: "Breaking Bad",
        parentIndex: 1,
        index: 1,
        parentRatingKey: "99",
      } as unknown as PreparedSource["item"],
      playable: {
        type: "episode",
        title: "Pilot",
        ratingKey: "2",
        key: "/library/metadata/2",
        thumb: "",
        art: "",
        addedAt: 0,
        updatedAt: 0,
        grandparentTitle: "Breaking Bad",
        parentIndex: 1,
        index: 1,
        parentRatingKey: "99",
        Marker: [],
        Media: [],
      } as unknown as PreparedSource["playable"],
    });
    const setters = makeSetters();
    applyPreparedMetadata(prepared, setters);
    expect(setters.setTitle).toHaveBeenCalledWith("Breaking Bad");
    expect(setters.setSubtitle).toHaveBeenCalledWith("S01E01 — Pilot");
    expect(setters.setItemType).toHaveBeenCalledWith("episode");
    expect(setters.setParentRatingKey).toHaveBeenCalledWith("99");
  });

  it("sets audio/subtitle tracks and selections", () => {
    const prepared = makePreparedSource();
    const setters = makeSetters();
    applyPreparedMetadata(prepared, setters);
    expect(setters.setAudioTracks).toHaveBeenCalledWith(prepared.categorized.audio);
    expect(setters.setSubtitleTracks).toHaveBeenCalledWith(prepared.categorized.subtitles);
    expect(setters.setSelectedAudioId).toHaveBeenCalledWith(prepared.defaultAudio!.id);
    expect(setters.setSelectedSubtitleId).toHaveBeenCalledWith(prepared.defaultSub!.id);
  });

  it("falls back to first audio track id when defaultAudio is undefined", () => {
    const firstAudio = createPlexStream({ streamType: 2, id: 55 });
    const prepared = makePreparedSource({
      defaultAudio: undefined,
      categorized: {
        video: null,
        audio: [firstAudio],
        subtitles: [],
      },
    });
    const setters = makeSetters();
    applyPreparedMetadata(prepared, setters);
    expect(setters.setSelectedAudioId).toHaveBeenCalledWith(55);
  });

  it("sets selectedSubtitleId to null when defaultSub is undefined", () => {
    const prepared = makePreparedSource({ defaultSub: undefined });
    const setters = makeSetters();
    applyPreparedMetadata(prepared, setters);
    expect(setters.setSelectedSubtitleId).toHaveBeenCalledWith(null);
  });

  it("sets chapters from prepared.part.Chapter", () => {
    const prepared = makePreparedSource();
    const setters = makeSetters();
    applyPreparedMetadata(prepared, setters);
    expect(setters.setChapters).toHaveBeenCalledWith(prepared.part.Chapter);
  });

  it("prefers item-level chapters from an includeChapters=1 response", () => {
    const chapters = [0, 20000, 40000].map((start, i) => ({ id: i + 1, startTimeOffset: start, endTimeOffset: start + 20000, index: i + 1 }));
    const base = makePreparedSource();
    const prepared = makePreparedSource({
      item: { ...base.item, Chapter: chapters },
      part: createPlexMediaPart({ id: 42 }),
    } as Partial<PreparedSource>);
    const setters = makeSetters();
    applyPreparedMetadata(prepared, setters);
    expect(setters.setChapters).toHaveBeenCalledWith(chapters);
  });

  it("sets partId from prepared.part.id", () => {
    const prepared = makePreparedSource();
    const setters = makeSetters();
    applyPreparedMetadata(prepared, setters);
    expect(setters.setPartId).toHaveBeenCalledWith(42);
  });

  it("sets isLocalPlayback to true for local sources", () => {
    const prepared = makePreparedSource({ isLocal: true, sourceKind: "local" });
    const setters = makeSetters();
    applyPreparedMetadata(prepared, setters);
    expect(setters.setIsLocalPlayback).toHaveBeenCalledWith(true);
  });

  it("skipCodecCheck divergence: both backends use same PreparedSource — no field for it", () => {
    // skipCodecCheck is a prepareSource INPUT arg, not an output field.
    // This test confirms PreparedSource has no skipCodecCheck property so
    // applyPreparedMetadata remains truly unified.
    const prepared = makePreparedSource();
    expect("skipCodecCheck" in prepared).toBe(false);
  });
});

// ── refreshDownloadedSubtitles (prexu-bgz.31) ──

describe("refreshDownloadedSubtitles (prexu-bgz.31)", () => {
  const server = { uri: "https://server", accessToken: "tok" };
  const newTrack = createPlexStream({ streamType: 3, id: 99, languageCode: "jpn" });
  const existingTrack = createPlexStream({ streamType: 3, id: 20, languageCode: "eng" });

  beforeEach(() => {
    mockWaitForDownloadedSubtitle.mockReset();
    mockSetSelectedSubtitleStream.mockReset();
  });

  it("calls onTracksUpdated and onSelectSubtitle with new stream id", async () => {
    mockWaitForDownloadedSubtitle.mockResolvedValue({
      tracks: [existingTrack, newTrack],
      added: newTrack,
    });
    mockSetSelectedSubtitleStream.mockResolvedValue(undefined);

    const partIdRef = { current: 42 as number | undefined };
    const initGenRef = { current: 0 };
    const onTracksUpdated = vi.fn();
    const onSelectSubtitle = vi.fn().mockResolvedValue(undefined);

    await refreshDownloadedSubtitles({
      server,
      ratingKey: "1",
      partIdRef,
      initGenRef,
      prevSubIds: [existingTrack.id],
      onTracksUpdated,
      onSelectSubtitle,
    });

    expect(onTracksUpdated).toHaveBeenCalledWith([existingTrack, newTrack]);
    expect(onSelectSubtitle).toHaveBeenCalledWith(99);
    expect(mockSetSelectedSubtitleStream).toHaveBeenCalledWith(
      server.uri,
      server.accessToken,
      42,
      99,
    );
  });

  it("does nothing when waitForDownloadedSubtitle returns null", async () => {
    mockWaitForDownloadedSubtitle.mockResolvedValue(null);

    const onTracksUpdated = vi.fn();
    const onSelectSubtitle = vi.fn();

    await refreshDownloadedSubtitles({
      server,
      ratingKey: "1",
      partIdRef: { current: 1 },
      initGenRef: { current: 0 },
      prevSubIds: [],
      onTracksUpdated,
      onSelectSubtitle,
    });

    expect(onTracksUpdated).not.toHaveBeenCalled();
    expect(onSelectSubtitle).not.toHaveBeenCalled();
  });

  it("abandons mid-flight when initGenRef changes before the wait resolves", async () => {
    const initGenRef = { current: 0 };
    mockWaitForDownloadedSubtitle.mockImplementation(async () => {
      // Bump generation to simulate a new episode starting.
      initGenRef.current = 1;
      return {
        tracks: [newTrack],
        added: newTrack,
      };
    });

    const onTracksUpdated = vi.fn();
    const onSelectSubtitle = vi.fn();

    await refreshDownloadedSubtitles({
      server,
      ratingKey: "1",
      partIdRef: { current: 1 },
      initGenRef,
      prevSubIds: [],
      onTracksUpdated,
      onSelectSubtitle,
    });

    // Superseded — should bail out after waitForDownloadedSubtitle returns.
    expect(onTracksUpdated).not.toHaveBeenCalled();
    expect(onSelectSubtitle).not.toHaveBeenCalled();
  });

  it("continues when partIdRef is undefined (skips server persist)", async () => {
    mockWaitForDownloadedSubtitle.mockResolvedValue({
      tracks: [newTrack],
      added: newTrack,
    });

    const onTracksUpdated = vi.fn();
    const onSelectSubtitle = vi.fn().mockResolvedValue(undefined);

    await refreshDownloadedSubtitles({
      server,
      ratingKey: "1",
      partIdRef: { current: undefined },
      initGenRef: { current: 0 },
      prevSubIds: [],
      onTracksUpdated,
      onSelectSubtitle,
    });

    // No partId — server persist is skipped, but selection still proceeds.
    expect(mockSetSelectedSubtitleStream).not.toHaveBeenCalled();
    expect(onSelectSubtitle).toHaveBeenCalledWith(newTrack.id);
  });

  it("continues gracefully when setSelectedSubtitleStream throws", async () => {
    mockWaitForDownloadedSubtitle.mockResolvedValue({
      tracks: [newTrack],
      added: newTrack,
    });
    mockSetSelectedSubtitleStream.mockRejectedValue(new Error("server error"));

    const onTracksUpdated = vi.fn();
    const onSelectSubtitle = vi.fn().mockResolvedValue(undefined);

    // Should not throw — persist is best-effort.
    await refreshDownloadedSubtitles({
      server,
      ratingKey: "1",
      partIdRef: { current: 42 },
      initGenRef: { current: 0 },
      prevSubIds: [],
      onTracksUpdated,
      onSelectSubtitle,
    });

    expect(onSelectSubtitle).toHaveBeenCalledWith(newTrack.id);
  });
});

describe("platform-aware direct play", () => {
  afterEach(() => vi.unstubAllGlobals());

  const platforms = ["Macintosh", "Windows NT 10.0", "X11; Linux x86_64", "unknown"];
  const cases: [string, string, boolean, boolean][] = [
    ["h264", "aac", true, true],
    ["avc1", "mp3", true, true],
    ["h264", "flac", true, true],
    ["h264", "opus", true, true],
    ["hevc", "aac", true, false],
    ["hvc1", "aac", true, false],
    ["hev1", "aac", true, false],
    ["h264", "ac3", true, false],
    ["h264", "eac3", true, false],
    ["HEVC", "EAC3", true, false],
    ["h264", "truehd", false, false],
    ["h264", "dts", false, false],
    ["h264", "dca", false, false],
    ["hevc", "truehd", false, false],
    ["hevc", "dts", false, false],
    ["vp9", "aac", false, false],
  ];

  describe.each(platforms)("%s", (platform) => {
    it.each(cases)("%s + %s preserves platform codec policy", async (videoCodec, audioCodec, mac, other) => {
      vi.stubGlobal("navigator", { userAgent: platform });
      const media = createPlexMediaInfo({
        videoCodec, audioCodec, videoProfile: "main 10",
        Part: [createPlexMediaPart({ container: "mp4", Stream: [createPlexStream({ streamType: 1, bitDepth: 10 })] })],
      });
      expect(await canDirectPlay(media)).toBe(platform === "Macintosh" ? mac : other);
    });

    it.each(["av1", "av01"])("%s requires a successful Mac probe", async (videoCodec) => {
      const decodingInfo = vi.fn().mockResolvedValue({ supported: true });
      vi.stubGlobal("navigator", { userAgent: platform, mediaCapabilities: { decodingInfo } });
      const media = createPlexMediaInfo({ videoCodec, audioCodec: "aac", Part: [createPlexMediaPart({ container: "mp4" })] });
      expect(await canDirectPlay(media)).toBe(platform === "Macintosh");
      expect(decodingInfo).toHaveBeenCalledTimes(platform === "Macintosh" ? 1 : 0);
    });
  });

  it.each([undefined, {}, { decodingInfo: vi.fn().mockResolvedValue({ supported: false }) }, { decodingInfo: vi.fn().mockRejectedValue(new TypeError("unsupported")) }])("rejects AV1 without affirmative capability evidence (%j)", async (mediaCapabilities) => {
    vi.stubGlobal("navigator", { userAgent: "Macintosh", mediaCapabilities });
    expect(await canDirectPlay(createPlexMediaInfo({ videoCodec: "av1" }))).toBe(false);
  });

  it("probes file decoding with video dimensions, bitrate and bit depth", async () => {
    const decodingInfo = vi.fn().mockResolvedValue({ supported: true });
    vi.stubGlobal("navigator", { userAgent: "Macintosh", mediaCapabilities: { decodingInfo } });
    const media = createPlexMediaInfo({ videoCodec: "av1", audioCodec: "aac", videoFrameRate: "24p", Part: [createPlexMediaPart({ container: "mp4", Stream: [createPlexStream({ streamType: 1, width: 3840, height: 2160, bitrate: 12000, bitDepth: 10 })] })] });
    expect(await canDirectPlay(media)).toBe(true);
    expect(decodingInfo).toHaveBeenCalledWith({ type: "file", video: { contentType: 'video/mp4; codecs="av01.0.08M.10"', width: 3840, height: 2160, bitrate: 12000000, framerate: 24 } });
  });

  it("falls back when the capability probe never settles", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("navigator", {
        userAgent: "Macintosh",
        mediaCapabilities: { decodingInfo: () => new Promise(() => {}) },
      });
      const decision = canDirectPlay(createPlexMediaInfo({ videoCodec: "av1" }));
      await vi.advanceTimersByTimeAsync(1500);
      expect(await decision).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["mkv", "avi", "webm"])("keeps the %s container restriction on Mac", async (container) => {
    const decodingInfo = vi.fn().mockResolvedValue({ supported: true });
    vi.stubGlobal("navigator", { userAgent: "Macintosh", mediaCapabilities: { decodingInfo } });
    for (const videoCodec of ["hevc", "av1"]) {
      expect(await canDirectPlay(createPlexMediaInfo({ videoCodec, audioCodec: "ac3", Part: [createPlexMediaPart({ container })] }))).toBe(false);
    }
    expect(decodingInfo).not.toHaveBeenCalled();
  });
});
