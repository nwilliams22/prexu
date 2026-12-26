import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onWatchStateChangedDetail } from "../services/watch-state-events";
import WatchedToggleButton from "./WatchedToggleButton";

vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({
    server: { uri: "https://plex.test", accessToken: "token" },
  }),
}));

vi.mock("../hooks/useToast", () => ({
  useToast: () => ({ toast: vi.fn(), toasts: [], dismiss: vi.fn(), dismissAll: vi.fn() }),
}));

const mockMarkWatched = vi.fn(() => Promise.resolve());
const mockMarkUnwatched = vi.fn(() => Promise.resolve());
vi.mock("../services/plex-library", () => ({
  markAsWatched: (...args: unknown[]) => mockMarkWatched(...args),
  markAsUnwatched: (...args: unknown[]) => mockMarkUnwatched(...args),
}));

describe("WatchedToggleButton", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMarkWatched.mockResolvedValue();
    mockMarkUnwatched.mockResolvedValue();
  });

  it("renders 'Mark as Watched' text when isWatched is false", () => {
    render(<WatchedToggleButton ratingKey="123" isWatched={false} />);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByText("Mark as Watched")).toBeInTheDocument();
  });

  it("renders 'Mark as Unwatched' text when isWatched is true", () => {
    render(<WatchedToggleButton ratingKey="123" isWatched={true} />);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByText("Mark as Unwatched")).toBeInTheDocument();
  });

  it("calls markAsWatched when clicking an unwatched item", async () => {
    const user = userEvent.setup();
    render(<WatchedToggleButton ratingKey="456" isWatched={false} />);

    await user.click(screen.getByText("Mark as Watched"));

    expect(mockMarkWatched).toHaveBeenCalledWith(
      "https://plex.test",
      "token",
      "456"
    );
    expect(mockMarkUnwatched).not.toHaveBeenCalled();
  });

  it("calls markAsUnwatched when clicking a watched item", async () => {
    const user = userEvent.setup();
    render(<WatchedToggleButton ratingKey="789" isWatched={true} />);

    await user.click(screen.getByText("Mark as Unwatched"));

    expect(mockMarkUnwatched).toHaveBeenCalledWith(
      "https://plex.test",
      "token",
      "789"
    );
    expect(mockMarkWatched).not.toHaveBeenCalled();
  });

  it("calls onToggled callback after toggling", async () => {
    const onToggled = vi.fn();
    const user = userEvent.setup();
    render(
      <WatchedToggleButton
        ratingKey="123"
        isWatched={false}
        onToggled={onToggled}
      />
    );

    await user.click(screen.getByText("Mark as Watched"));

    expect(onToggled).toHaveBeenCalledOnce();
  });

  it("flips after each click even while the parent still has the old state", async () => {
    const user = userEvent.setup();
    render(<WatchedToggleButton ratingKey="123" isWatched={false} />);

    await user.click(screen.getByRole("button", { name: "Mark as Watched" }));
    await user.click(screen.getByRole("button", { name: "Mark as Unwatched" }));

    expect(screen.getByRole("button", { name: "Mark as Watched" })).toBeEnabled();
    expect(mockMarkWatched).toHaveBeenCalledOnce();
    expect(mockMarkUnwatched).toHaveBeenCalledOnce();
  });

  it("follows the parent's watch state and a change of item", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<WatchedToggleButton ratingKey="1" isWatched={false} />);
    rerender(<WatchedToggleButton ratingKey="1" isWatched={true} />);
    expect(screen.getByRole("button", { name: "Mark as Unwatched" })).toBeInTheDocument();
    rerender(<WatchedToggleButton ratingKey="1" isWatched={false} />);
    await user.click(screen.getByRole("button", { name: "Mark as Watched" }));
    rerender(<WatchedToggleButton ratingKey="2" isWatched={false} />);
    expect(screen.getByRole("button", { name: "Mark as Watched" })).toBeInTheDocument();
  });

  it("publishes a resume reset before refreshing the parent", async () => {
    const listener = vi.fn();
    const unsubscribe = onWatchStateChangedDetail(listener);
    const onToggled = vi.fn(() => {
      expect(listener).toHaveBeenCalledWith({ ratingKey: "123", viewOffsetMs: 0, reset: true });
    });
    render(<WatchedToggleButton ratingKey="123" isWatched={true} onToggled={onToggled} />);
    try {
      await userEvent.setup().click(screen.getByRole("button", { name: "Mark as Unwatched" }));
      expect(onToggled).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
    }
  });

  it("does not flip, clear resume or refresh after a failed request", async () => {
    mockMarkWatched.mockRejectedValueOnce(new Error("offline"));
    const listener = vi.fn();
    const unsubscribe = onWatchStateChangedDetail(listener);
    const onToggled = vi.fn();
    render(<WatchedToggleButton ratingKey="123" isWatched={false} onToggled={onToggled} />);
    try {
      await userEvent.setup().click(screen.getByRole("button", { name: "Mark as Watched" }));
      expect(listener).not.toHaveBeenCalled();
      expect(onToggled).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Mark as Watched" })).toBeEnabled();
    } finally {
      unsubscribe();
    }
  });

  it("disables button during loading", async () => {
    let resolvePromise: () => void;
    mockMarkWatched.mockImplementation(
      () => new Promise<void>((resolve) => { resolvePromise = resolve; })
    );

    const user = userEvent.setup();
    render(<WatchedToggleButton ratingKey="123" isWatched={false} />);

    const button = screen.getByRole("button", { name: "Mark as Watched" });
    await user.click(button);

    expect(button).toBeDisabled();

    await act(async () => {
      resolvePromise!();
    });

    expect(button).not.toBeDisabled();
  });
});
