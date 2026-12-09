import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import ChapterStrip, { formatChapterStart, itemChapters } from "./ChapterStrip";
import type { PlexChapter, PlexMediaItem } from "../../types/library";

// Shape returned by the QA server for `/library/metadata/13?includeChapters=1`:
// top-level `Chapter`, a still, and no `tag`.
const unnamed = {
  id: 4,
  index: 1,
  startTimeOffset: 0,
  endTimeOffset: 60000,
  thumb: "/library/media/11/chapterImages/1",
} as PlexChapter;

describe("itemChapters", () => {
  it("reads the top-level Chapter list Plex returns with includeChapters=1", () => {
    expect(itemChapters({ Chapter: [unnamed] } as PlexMediaItem)).toEqual([unnamed]);
  });

  it("falls back to chapters nested under the first part", () => {
    const item = { Media: [{ Part: [{ Chapter: [unnamed] }] }] } as unknown as PlexMediaItem;
    expect(itemChapters(item)).toEqual([unnamed]);
  });

  it("is empty when Plex sent no chapters", () => {
    expect(itemChapters({} as PlexMediaItem)).toEqual([]);
  });
});

describe("formatChapterStart", () => {
  it("formats as m:ss under an hour and h:mm:ss past it", () => {
    expect(formatChapterStart(0)).toBe("0:00");
    expect(formatChapterStart(245_000)).toBe("4:05");
    expect(formatChapterStart(3_723_000)).toBe("1:02:03");
  });
});

describe("ChapterStrip", () => {
  it("renders nothing without chapters", () => {
    const { container } = render(<ChapterStrip chapters={[]} stillUrl={(p) => p} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows a still and a 'Chapter n' label for an unnamed chapter", () => {
    render(<ChapterStrip chapters={[unnamed]} stillUrl={(p) => `http://srv${p}`} />);
    const section = screen.getByRole("region", { name: "Chapters" });
    expect(section).toHaveTextContent("Chapter 1");
    expect(section).toHaveTextContent("0:00");
    expect(section.querySelector("img")).toHaveAttribute(
      "src",
      "http://srv/library/media/11/chapterImages/1",
    );
  });

  it("uses the chapter name when Plex has one, and the number when the still fails", () => {
    const named = { ...unnamed, id: 5, index: 2, tag: "Opening", startTimeOffset: 61_000 };
    render(<ChapterStrip chapters={[named]} stillUrl={(p) => p} />);
    const card = screen.getByTestId("chapter-card");
    expect(card).toHaveTextContent("Opening");
    expect(card).toHaveTextContent("1:01");
    fireEvent.error(card.querySelector("img")!);
    expect(card.querySelector("img")).toBeNull();
    expect(card).toHaveTextContent("2");
  });
});
