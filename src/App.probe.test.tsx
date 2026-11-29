import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { invoke } from "@tauri-apps/api/core";
import { useAuthState, type AuthContextValue } from "./hooks/useAuth";
vi.mock("./hooks/useAuth", () => ({
  useAuthState: vi.fn(), useAuth: vi.fn(),
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("./contexts/AppProviders", () => ({ default: () => null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
beforeEach(() => vi.clearAllMocks());
it("does not mount the ordinary auth hook for a native fixture run", () => {
  render(<App probeAuth={{ isAuthenticated: true } as AuthContextValue} />);
  expect(useAuthState).not.toHaveBeenCalled();
});
it("retains the ordinary auth hook without native fixture bootstrap", () => {
  render(<App />);
  expect(useAuthState).toHaveBeenCalledOnce();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps Mac startup concealed until the webview crosses a paint boundary", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => frames.push(callback)));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  render(<App />);
  await act(async () => {});
  expect(invoke).toHaveBeenCalledExactlyOnceWith("app_ready", { painted: false });
  act(() => frames.shift()!(0));
  expect(invoke).toHaveBeenCalledTimes(1);
  act(() => frames.shift()!(16));
  expect(invoke).toHaveBeenLastCalledWith("app_ready", { painted: true });
});

it("does not reveal a Mac startup that unmounts before paint", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => frames.push(callback)));
  const cancel = vi.fn();
  vi.stubGlobal("cancelAnimationFrame", cancel);
  const view = render(<App />);
  await act(async () => {});
  act(() => frames.shift()!(0));
  view.unmount();
  expect(cancel).toHaveBeenCalled();
  act(() => frames.shift()!(16));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("app_ready", { painted: false });
});

it("bounds reveal when a background Mac desktop suppresses paint callbacks", async () => {
  vi.useFakeTimers();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  render(<App />);
  await act(async () => {});
  expect(invoke).toHaveBeenCalledExactlyOnceWith("app_ready", { painted: false });
  act(() => vi.advanceTimersByTime(1000));
  expect(invoke).toHaveBeenLastCalledWith("app_ready", { painted: null });
});
