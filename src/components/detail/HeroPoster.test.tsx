import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import HeroPoster from "./HeroPoster";

describe("HeroPoster", () => {
  it("renders the image when there is a src", () => {
    render(<HeroPoster src="http://x/poster.jpg" title="Show" style={{}} />);
    expect(screen.getByRole("img", { name: "Show" }).tagName).toBe("IMG");
  });

  it("shows a titled tile instead of a broken image when there is no thumb", () => {
    render(<HeroPoster src="" title="Prexu QA Seasons" style={{}} />);
    const tile = screen.getByTestId("hero-poster-fallback");
    expect(tile).toHaveAttribute("role", "img");
    expect(tile).toHaveAccessibleName("Prexu QA Seasons");
    expect(tile).toHaveTextContent("Prexu QA Seasons");
  });

  it("falls back to the tile when the image fails to load", () => {
    render(<HeroPoster src="http://x/missing.jpg" title="Season 1" style={{}} />);
    fireEvent.error(screen.getByRole("img", { name: "Season 1" }));
    expect(screen.getByTestId("hero-poster-fallback")).toHaveTextContent("Season 1");
  });
});
