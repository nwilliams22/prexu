import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import ScrubPreviewImage from "./ScrubPreviewImage";

afterEach(() => vi.useRealTimers());

describe("scrub preview requests", () => {
  it("does not load before hover and coalesces fast pointer movement", () => {
    vi.useFakeTimers();
    const view = render(<ScrubPreviewImage url={null} />);
    act(() => vi.advanceTimersByTime(1000));
    expect(view.container.querySelector("img")).toBeNull();
    view.rerender(<ScrubPreviewImage url="/index/1000" />);
    act(() => vi.advanceTimersByTime(60));
    view.rerender(<ScrubPreviewImage url="/index/2000" />);
    act(() => vi.advanceTimersByTime(119));
    expect(view.container.querySelector("img")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(view.container.querySelector("img")).toHaveAttribute("src", "/index/2000");
  });

  it("hides stale frames and falls back on image failure", () => {
    vi.useFakeTimers();
    const view = render(<ScrubPreviewImage url="/index/1000" />);
    act(() => vi.advanceTimersByTime(120));
    fireEvent.load(view.container.querySelector("img")!);
    expect(view.container.querySelector("img")).toBeVisible();
    view.rerender(<ScrubPreviewImage url="/index/2000" />);
    expect(view.container.querySelector("img")).not.toBeVisible();
    act(() => vi.advanceTimersByTime(120));
    fireEvent.error(view.container.querySelector("img")!);
    expect(view.container.querySelector("img")).toBeNull();
    view.rerender(<ScrubPreviewImage url="/index/3000" />);
    act(() => vi.advanceTimersByTime(120));
    expect(view.container.querySelector("img")).toBeNull();
  });

  it("cancels pending work on hover exit and isolates a new source", () => {
    vi.useFakeTimers();
    const view = render(<ScrubPreviewImage key="a" url="/a/1000" />);
    view.rerender(<ScrubPreviewImage key="a" url={null} />);
    act(() => vi.advanceTimersByTime(120));
    expect(view.container.querySelector("img")).toBeNull();
    view.rerender(<ScrubPreviewImage key="b" url="/b/1000" />);
    act(() => vi.advanceTimersByTime(120));
    expect(view.container.querySelector("img")).toHaveAttribute("src", "/b/1000");
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
