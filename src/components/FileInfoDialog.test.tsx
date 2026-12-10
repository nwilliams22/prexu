import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { PlexStream } from "../types/library";

const mockGetItemFileInfo = vi.fn();
vi.mock("../services/plex-library", () => ({
  getItemFileInfo: (...args: unknown[]) => mockGetItemFileInfo(...args),
}));
vi.mock("../services/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), trace: vi.fn() },
}));

import FileInfoDialog, {
  describeStream,
  fileNameOf,
  formatFileSize,
  matchInfoOf,
} from "./FileInfoDialog";

function stream(p: Partial<PlexStream>): PlexStream {
  return { id: 1, streamType: 1, codec: "h264", index: 0, displayTitle: "", ...p };
}

const twoVersionMovie = {
  ratingKey: "101",
  key: "/library/metadata/101",
  type: "movie",
  title: "Wrong Title",
  year: 1999,
  summary: "",
  thumb: "",
  art: "",
  addedAt: 0,
  updatedAt: 0,
  guid: "plex://movie/abc123",
  Guid: [{ id: "imdb://tt0000001" }, { id: "tmdb://42" }],
  Media: [
    {
      id: 1,
      duration: 5_400_000,
      bitrate: 12000,
      videoResolution: "1080",
      videoCodec: "h264",
      audioCodec: "dts",
      audioChannels: 6,
      Part: [
        {
          id: 11,
          key: "/library/parts/11/file.mkv",
          duration: 5_400_000,
          file: "/media/movies/Right Title (2004)/Right Title (2004).mkv",
          size: 8_589_934_592,
          container: "mkv",
          Stream: [
            stream({ id: 111, streamType: 1, codec: "h264", width: 1920, height: 1080, bitrate: 10000 }),
            stream({ id: 112, streamType: 2, codec: "dts", channels: 6, language: "English" }),
            stream({ id: 113, streamType: 3, codec: "srt", language: "English", key: "/library/streams/113" }),
          ],
        },
      ],
    },
    {
      id: 2,
      duration: 5_400_000,
      bitrate: 4000,
      videoResolution: "1080",
      videoCodec: "av1",
      audioCodec: "opus",
      audioChannels: 2,
      Part: [
        {
          id: 21,
          key: "/library/parts/21/file.mkv",
          duration: 5_400_000,
          file: "/media/movies/Right Title (2004)/Right Title (2004) - av1.mkv",
          size: 2_147_483_648,
          container: "mkv",
          Stream: [stream({ id: 211, streamType: 1, codec: "av1", width: 1920, height: 1080, bitDepth: 10 })],
        },
      ],
    },
  ],
};

describe("FileInfoDialog helpers", () => {
  it("formats sizes in binary units", () => {
    expect(formatFileSize(2_147_483_648)).toBe("2.00 GB");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(0)).toBeUndefined();
  });

  it("takes the file name from POSIX and Windows paths", () => {
    expect(fileNameOf("/a/b/Movie (2004).mkv")).toBe("Movie (2004).mkv");
    expect(fileNameOf("D:\\Movies\\Movie.mp4")).toBe("Movie.mp4");
  });

  it("describes video, audio and subtitle streams", () => {
    expect(describeStream(stream({ codec: "hevc", width: 3840, height: 2160, bitDepth: 10, bitrate: 25000 })))
      .toBe("HEVC · 3840x2160 · 10-bit · 25.0 Mbps");
    expect(describeStream(stream({ streamType: 2, codec: "eac3", channels: 6, bitrate: 640, language: "English" })))
      .toBe("EAC3 · 5.1 · 640 kbps · English");
    expect(describeStream(stream({ streamType: 3, codec: "pgs", language: "French", forced: true })))
      .toBe("PGS · French · forced · embedded");
  });

  it("labels an episode match with show, SxxEyy and episode title", () => {
    const m = matchInfoOf({
      ...twoVersionMovie,
      type: "episode",
      title: "Pilot",
      grandparentTitle: "Some Show",
      parentIndex: 1,
      index: 2,
      Guid: undefined,
    });
    expect(m.label).toBe("Some Show — S01E02 — Pilot");
    expect(m.externalIds).toEqual([]);
  });
});

describe("FileInfoDialog", () => {
  beforeEach(() => {
    mockGetItemFileInfo.mockReset();
  });

  it("lists every version with its full path, streams and the Plex match", async () => {
    mockGetItemFileInfo.mockResolvedValue(twoVersionMovie);
    render(<FileInfoDialog serverUri="https://plex.test" serverToken="tok" ratingKey="101" title="Wrong Title" onClose={() => {}} />);

    expect(await screen.findAllByTestId("file-info-version")).toHaveLength(2);
    expect(mockGetItemFileInfo).toHaveBeenCalledWith("https://plex.test", "tok", "101", expect.any(AbortSignal));

    const paths = screen.getAllByTestId("file-info-path").map((p) => p.textContent);
    expect(paths).toEqual([
      "/media/movies/Right Title (2004)/Right Title (2004).mkv",
      "/media/movies/Right Title (2004)/Right Title (2004) - av1.mkv",
    ]);
    expect(screen.getByTestId("file-info-match-label")).toHaveTextContent("Wrong Title (1999)");
    expect(screen.getByText("plex://movie/abc123")).toBeInTheDocument();
    expect(screen.getByText(/imdb:\/\/tt0000001/)).toBeInTheDocument();
    expect(screen.getByText("Version 1 of 2 · 1080p · 12.0 Mbps")).toBeInTheDocument();
    expect(screen.getAllByTestId("file-info-stream-audio")[0]).toHaveTextContent("DTS · 5.1 · English");
    expect(screen.getByTestId("file-info-stream-subtitle")).toHaveTextContent("SRT · English · external");
    expect(screen.getByText("8.00 GB")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: /File info — Wrong Title/ })).toBeInTheDocument();
  });

  it("copies the full path to the clipboard and announces it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mockGetItemFileInfo.mockResolvedValue(twoVersionMovie);
    render(<FileInfoDialog serverUri="https://plex.test" serverToken="tok" ratingKey="101" title="x" onClose={() => {}} />);

    const copy = await screen.findByRole("button", { name: "Copy path of Right Title (2004) - av1.mkv" });
    fireEvent.click(copy);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("/media/movies/Right Title (2004)/Right Title (2004) - av1.mkv"),
    );
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Copied path: Right Title (2004) - av1.mkv"),
    );
  });

  it("says so when Plex returns no path to this account", async () => {
    const noPath = structuredClone(twoVersionMovie);
    noPath.Media = [noPath.Media[0]!];
    noPath.Media[0]!.Part[0]!.file = "";
    mockGetItemFileInfo.mockResolvedValue(noPath);
    render(<FileInfoDialog serverUri="u" serverToken="t" ratingKey="101" title="x" onClose={() => {}} />);
    expect(await screen.findByText("Plex did not return a path for this account.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Copy path/ })).toBeNull();
  });

  it("shows an error when the fetch fails and closes on Escape", async () => {
    mockGetItemFileInfo.mockRejectedValue(new Error("boom"));
    const onClose = vi.fn();
    render(<FileInfoDialog serverUri="u" serverToken="t" ratingKey="101" title="x" onClose={onClose} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load file info");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
