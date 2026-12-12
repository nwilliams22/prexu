import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import SplashScreen from "./SplashScreen";
import markUrl from "../../assets/brand/prexu-logo-mark.svg";

describe("SplashScreen", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders the Prexu title", () => {
    render(<SplashScreen ready={false} />);
    expect(screen.getByText("Prexu")).toBeInTheDocument();
  });

  it("renders a loading spinner", () => {
    const { container } = render(<SplashScreen ready={false} />);
    expect(container.querySelector(".loading-spinner")).toBeInTheDocument();
  });

  it("renders the Prexu logo mark", () => {
    render(<SplashScreen ready={false} />);
    const mark = screen.getByTestId("brand-mark");
    expect(mark).toHaveAttribute("src", markUrl);
    expect(mark).toHaveAttribute("height", "64");
  });

  it("stays visible when not ready", () => {
    render(<SplashScreen ready={false} />);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText("Prexu")).toBeInTheDocument();
  });

  it("starts fade out after min display time when ready", () => {
    const { container } = render(<SplashScreen ready={true} />);
    // Before min display time elapses, still visible with opacity 1
    expect(container.firstChild).not.toBeNull();

    // Advance past MIN_DISPLAY_MS (700ms)
    act(() => {
      vi.advanceTimersByTime(800);
    });
    // After fade starts, opacity should be 0
    const outerDiv = container.firstChild as HTMLElement;
    if (outerDiv) {
      expect(outerDiv.style.opacity).toBe("0");
    }
  });

  it("comes back as the Installing view when an update starts after it was dismissed", () => {
    const { rerender, container } = render(<SplashScreen ready={true} />);
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(screen.queryByText("Prexu")).not.toBeInTheDocument();

    // Install started from the sidebar.
    rerender(<SplashScreen ready={true} updating={true} updateProgress={40} />);
    expect(screen.getByText("Installing update...")).toBeInTheDocument();
    expect(screen.getByText("40%")).toBeInTheDocument();
    expect((container.firstChild as HTMLElement).style.opacity).toBe("1");

    // A failed install hands the screen back.
    rerender(<SplashScreen ready={true} updating={false} />);
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(screen.queryByText("Installing update...")).not.toBeInTheDocument();
  });

  it("becomes hidden after fade out completes", () => {
    render(<SplashScreen ready={true} />);
    // Advance past MIN_DISPLAY_MS + fade duration (700 + 400 = 1100ms)
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(screen.queryByText("Prexu")).not.toBeInTheDocument();
  });

  it("returns null after hidden state", () => {
    const { container } = render(<SplashScreen ready={true} />);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(container.firstChild).toBeNull();
  });

  it("cleans up timers on unmount", () => {
    const { unmount } = render(<SplashScreen ready={true} />);
    // Should not throw when unmounted before timers fire
    unmount();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
  });
});
