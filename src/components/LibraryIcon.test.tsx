import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import LibraryIcon from "./LibraryIcon";

describe("LibraryIcon", () => {
  it("renders an svg element", () => {
    const { container } = render(<LibraryIcon type="movie" />);
    const svg = container.querySelector("svg");
    expect(svg).toBeInTheDocument();
  });

  it("uses default size of 20", () => {
    const { container } = render(<LibraryIcon type="movie" />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("20");
    expect(svg.getAttribute("height")).toBe("20");
  });

  it("accepts custom size", () => {
    const { container } = render(<LibraryIcon type="movie" size={32} />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("32");
    expect(svg.getAttribute("height")).toBe("32");
  });

  it("uses default color of currentColor", () => {
    const { container } = render(<LibraryIcon type="movie" />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("stroke")).toBe("currentColor");
  });

  it("accepts custom color", () => {
    const { container } = render(<LibraryIcon type="show" color="#ff0000" />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("stroke")).toBe("#ff0000");
  });

  it.each([
    ["movie", "lucide-film"],
    ["show", "lucide-tv"],
    ["artist", "lucide-music"],
    ["photo", "lucide-camera"],
    ["other", "lucide-folder"],
  ])("renders the Lucide glyph for %s", (type, cls) => {
    const { container } = render(<LibraryIcon type={type as "movie"} />);
    const svg = container.querySelector("svg")!;
    expect(svg.classList.contains(cls)).toBe(true);
    expect(svg.getAttribute("stroke-width")).toBe("2");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
  });

  it("all icon types share viewBox 0 0 24 24", () => {
    const types = ["movie", "show", "artist", "photo"] as const;
    for (const type of types) {
      const { container } = render(<LibraryIcon type={type} />);
      const svg = container.querySelector("svg")!;
      expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
    }
  });
});
