import { describe, it, expect, vi } from "vitest";
import { createRef } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import ActivityPanel from "./ActivityPanel";

vi.mock("../hooks/useServerActivity", () => ({
  useServerActivity: () => ({ activities: [], sessions: [] }),
}));
vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({ server: null }),
}));

async function renderPanel() {
  vi.useFakeTimers();
  const onClose = vi.fn();
  const anchorRef = createRef<HTMLButtonElement>();
  const utils = render(
    <div>
      <button ref={anchorRef}>Activity</button>
      <p>elsewhere</p>
      <ActivityPanel onClose={onClose} anchorRef={anchorRef} />
    </div>,
  );
  // The outside-click listener is armed after a short delay.
  await act(async () => { vi.advanceTimersByTime(100); });
  vi.useRealTimers();
  return { ...utils, onClose };
}

describe("ActivityPanel", () => {
  it("closes on a press outside the panel", async () => {
    const { getByText, onClose } = await renderPanel();
    fireEvent.mouseDown(getByText("elsewhere"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores a press on its toggle button, so a second click can close it (BAD-722)", async () => {
    const { getByText, onClose } = await renderPanel();
    fireEvent.mouseDown(getByText("Activity", { selector: "button" }));
    expect(onClose).not.toHaveBeenCalled();
  });
});
