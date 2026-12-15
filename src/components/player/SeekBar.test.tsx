import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import { createRef } from "react";
import SeekBar, { chapterAt, chapterLabel } from "./SeekBar";
import type { UseSeekBarResult } from "../../hooks/useSeekBar";
import type { PlexChapter } from "../../types/library";

const chapters: PlexChapter[] = [
  { id: 1, index: 1, startTimeOffset: 0, endTimeOffset: 60000, tag: "Chapter 1" },
  { id: 2, index: 2, startTimeOffset: 60000, endTimeOffset: 120000, tag: "The Oude Kerk", thumb: "/still/2" },
  { id: 3, index: 3, startTimeOffset: 120000, endTimeOffset: 200000, tag: "" },
];

function seekBar(over: Partial<UseSeekBarResult> = {}): UseSeekBarResult {
  return {
    seekBarRef: createRef<HTMLDivElement>(),
    isDragging: false,
    hoverTime: null,
    hoverX: 0,
    progressPercent: 40,
    bufferedPercent: 60,
    clearHover: vi.fn(),
    handleSeekMouseDown: vi.fn(),
    handleSeekHover: vi.fn(),
    handleTouchStart: vi.fn(),
    handleTouchMove: vi.fn(),
    handleTouchEnd: vi.fn(),
    ...over,
  };
}

describe("SeekBar (A · Cinema timeline)", () => {
  afterEach(() => vi.useRealTimers());
  it("finds the chapter at a time and labels it", () => {
    expect(chapterAt(chapters, 30)?.index).toBe(1);
    expect(chapterAt(chapters, 90)?.index).toBe(2);
    expect(chapterAt(chapters, 150)?.index).toBe(3);
    expect(chapterAt([], 10)).toBeNull();
    // Generic "Chapter N" and empty names do not repeat the number.
    expect(chapterLabel(chapters[0]!)).toBe("Chapter 1");
    expect(chapterLabel(chapters[1]!)).toBe("Chapter 2 · The Oude Kerk");
    expect(chapterLabel(chapters[2]!)).toBe("Chapter 3");
  });

  it("draws a tick at each chapter start after the first and names the current chapter", () => {
    render(
      <SeekBar seekBar={seekBar()} currentTime={80} duration={200} mobile={false} chapters={chapters} />,
    );
    const ticks = screen.getAllByTestId("seek-chapter-tick");
    expect(ticks.map((t) => t.style.left)).toEqual(["30%", "60%"]);
    expect(screen.getByTestId("seek-chapter")).toHaveTextContent("Chapter 2 · The Oude Kerk");
    expect(screen.getByRole("slider", { name: "Seek" })).toHaveAttribute(
      "aria-valuetext",
      "1:20, Chapter 2 · The Oude Kerk",
    );
  });

  it("has no ticks or chapter label without chapters", () => {
    render(<SeekBar seekBar={seekBar()} currentTime={80} duration={200} mobile={false} />);
    expect(screen.queryByTestId("seek-chapter-tick")).toBeNull();
    expect(screen.queryByTestId("seek-chapter")).toBeNull();
    expect(screen.queryByTestId("seek-preview")).toBeNull();
  });

  it("loads the hovered index image lazily, with time and chapter name", () => {
    vi.useFakeTimers();
    const stillUrl = vi.fn((p: string) => `http://srv${p}`);
    render(
      <SeekBar
        seekBar={seekBar({ hoverTime: 95, hoverX: 300 })}
        currentTime={10}
        duration={200}
        mobile={false}
        chapters={chapters}
        stillUrl={stillUrl}
        previewIndexPath="/library/parts/42/indexes/sd"
      />,
    );
    const preview = screen.getByTestId("seek-preview");
    expect(preview).toHaveTextContent("1:35");
    expect(preview).toHaveTextContent("Chapter 2 · The Oude Kerk");
    expect(preview.querySelector("img")).toBeNull();
    act(() => vi.advanceTimersByTime(120));
    const image = preview.querySelector("img")!;
    expect(image).toHaveAttribute("src", "http://srv/library/parts/42/indexes/sd/95000");
    expect(image).not.toBeVisible();
    fireEvent.load(image);
    expect(image).toBeVisible();
    expect(image).toHaveAttribute("decoding", "async");
  });
});

it("does not substitute chapter art for missing index thumbnails", () => {
  const stillUrl = vi.fn();
  render(<SeekBar seekBar={seekBar({ hoverTime: 95 })} currentTime={10}
    duration={200} mobile={false} chapters={chapters} stillUrl={stillUrl} />);
  expect(screen.getByTestId("seek-preview").querySelector("img")).toBeNull();
  expect(stillUrl).not.toHaveBeenCalled();
});
