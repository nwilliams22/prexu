import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { useRef } from "react";
import { usePageBehindPlayer } from "./usePageBehindPlayer";
import { useFocusPlayerOnOpen } from "./useFocusPlayerOnOpen";

vi.mock("../../services/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn() },
}));

const ctx = {
  session: null as { ratingKey: string } | null,
  isMinimized: false,
  isBrowserPiPActive: false,
};

vi.mock("../../contexts/PlayerContext", () => ({
  usePlayerSession: () => ({ session: ctx.session }),
  usePlayerMinimize: () => ({ isMinimized: ctx.isMinimized }),
  usePlayerBrowserPiP: () => ({ isBrowserPiPActive: ctx.isBrowserPiPActive }),
}));

/** Page layer (as AppLayout) plus, when open, a player sibling (as PlayerOverlay). */
function Harness() {
  const layerRef = useRef<HTMLDivElement>(null);
  const inert = usePageBehindPlayer(layerRef);
  return (
    <>
      <div ref={layerRef} data-testid="layer" inert={inert} aria-hidden={inert || undefined}>
        <button type="button">Play</button>
        <button type="button">Watch Together</button>
      </div>
      {ctx.session && !ctx.isMinimized ? <FakePlayer /> : null}
    </>
  );
}

function FakePlayer() {
  const ref = useRef<HTMLDivElement>(null);
  useFocusPlayerOnOpen(ref, !ctx.isBrowserPiPActive);
  return (
    <div ref={ref} tabIndex={-1} data-testid="player">
      <button type="button" aria-label="Seek">seek</button>
      <button type="button">Exit</button>
    </div>
  );
}

beforeEach(() => {
  ctx.session = null;
  ctx.isMinimized = false;
  ctx.isBrowserPiPActive = false;
});

describe("page behind the full player (BAD-782)", () => {
  it("leaves the page interactive with no session", () => {
    render(<Harness />);
    const layer = screen.getByTestId("layer");
    expect(layer.hasAttribute("inert")).toBe(false);
    expect(layer.getAttribute("aria-hidden")).toBeNull();
  });

  it("makes the page inert and moves focus into the player when it opens", () => {
    const { rerender } = render(<Harness />);
    const play = screen.getByRole("button", { name: "Play" });
    play.focus();
    expect(document.activeElement).toBe(play);

    ctx.session = { ratingKey: "13" };
    rerender(<Harness />);

    const layer = screen.getByTestId("layer");
    expect(layer.hasAttribute("inert")).toBe(true);
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).toBe(screen.getByTestId("player"));
  });

  it("returns focus to the control that opened the player on exit", () => {
    const { rerender } = render(<Harness />);
    const play = screen.getByRole("button", { name: "Play" });
    play.focus();
    ctx.session = { ratingKey: "13" };
    rerender(<Harness />);
    // User tabs to Exit and activates it; the player unmounts with focus on it.
    screen.getByRole("button", { name: "Exit" }).focus();

    ctx.session = null;
    act(() => rerender(<Harness />));

    expect(screen.getByTestId("layer").hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(play);
  });

  it("keeps the page interactive while minimized and in browser PiP", () => {
    const { rerender } = render(<Harness />);
    ctx.session = { ratingKey: "13" };
    ctx.isMinimized = true;
    rerender(<Harness />);
    expect(screen.getByTestId("layer").hasAttribute("inert")).toBe(false);

    ctx.isMinimized = false;
    ctx.isBrowserPiPActive = true;
    rerender(<Harness />);
    expect(screen.getByTestId("layer").hasAttribute("inert")).toBe(false);
    expect(document.activeElement).not.toBe(screen.getByTestId("player"));
  });

  it("does not steal focus back if something else was focused after exit", () => {
    const { rerender } = render(
      <>
        <Harness />
        <input aria-label="elsewhere" />
      </>,
    );
    screen.getByRole("button", { name: "Play" }).focus();
    ctx.session = { ratingKey: "13" };
    rerender(
      <>
        <Harness />
        <input aria-label="elsewhere" />
      </>,
    );
    const elsewhere = screen.getByLabelText("elsewhere");
    elsewhere.focus();
    ctx.session = null;
    rerender(
      <>
        <Harness />
        <input aria-label="elsewhere" />
      </>,
    );
    expect(document.activeElement).toBe(elsewhere);
  });
});
