/**
 * BAD-706: search activation from the rail, the field's active state,
 * Escape and focus return. Renders the real rail and the real SearchBar
 * together, the way AppLayout does.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import Sidebar from "./Sidebar";
import SearchBar from "./SearchBar";
import { DownloadsProvider } from "../hooks/useDownloads";
import type { DownloadsContextValue } from "../hooks/useDownloads";
import { __resetShellSearchForTests, useShellSearchOpen } from "../hooks/useShellSearch";

vi.mock("../services/downloads", () => ({
  startDownload: vi.fn(),
  cancelDownload: vi.fn(),
  deleteDownload: vi.fn(),
}));
vi.mock("../services/storage", () => ({
  getDownloadItems: vi.fn(() => Promise.resolve([])),
  saveDownloadItems: vi.fn(),
  getRecentSearches: vi.fn(async () => []),
  addRecentSearch: vi.fn(async () => []),
  removeRecentSearch: vi.fn(async () => []),
}));
vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({ server: { uri: "https://plex.test", accessToken: "tok", name: "Server" } }),
}));
vi.mock("../hooks/useLibrary", () => ({
  useLibrary: () => ({ sections: [], isLoading: false }),
}));
vi.mock("../hooks/useContentRequests", () => ({
  useContentRequests: () => ({ unreadCount: 0 }),
}));
vi.mock("../hooks/useServerHealth", () => ({
  useServerHealth: () => ({ status: "online", latencyMs: 12 }),
}));
vi.mock("../hooks/useBreakpoint", () => ({
  useBreakpoint: () => "desktop",
  isMobile: () => false,
  isTabletOrBelow: () => false,
}));
vi.mock("../hooks/useSearchSuggestions", () => ({
  useSearchSuggestions: () => ({ suggestions: [], isLoading: false }),
}));
vi.mock("../services/plex-library", () => ({
  scanLibrary: vi.fn(),
  refreshLibraryMetadata: vi.fn(),
  emptyLibraryTrash: vi.fn(),
}));
vi.mock("./UpdateNotification", () => ({ default: () => null }));

const noop = () => {};
const emptySet = new Set<string>();

const downloads: DownloadsContextValue = {
  downloads: [],
  isDownloaded: () => false,
  isDownloading: () => false,
  getDownload: () => undefined,
  queueDownload: vi.fn(),
  cancelDownload: vi.fn(),
  deleteDownload: vi.fn(),
  retryDownload: vi.fn(),
};

function Dim() {
  const open = useShellSearchOpen();
  return <div data-testid="dim" data-visible={open ? "true" : "false"} />;
}

function renderShell() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <DownloadsProvider value={downloads}>
        <Sidebar collapsed onToggle={noop} newSections={emptySet} onMarkSectionSeen={noop} />
        <button type="button">Hero play</button>
        <SearchBar />
        <Dim />
      </DownloadsProvider>
    </MemoryRouter>,
  );
}

const field = () => screen.getByRole("combobox", { name: "Search movies, shows, episodes" });
const pill = () => document.querySelector<HTMLElement>("[data-shell-search]")!;
const railSearch = () => screen.getByRole("button", { name: "Search" });
const railHome = () => screen.getByRole("button", { name: "Home" });

describe("shell search activation (BAD-706)", () => {
  beforeEach(() => __resetShellSearchForTests());
  afterEach(() => vi.useRealTimers());

  it("is idle until the field has focus", () => {
    renderShell();
    expect(pill()).toHaveAttribute("data-active", "false");
    expect(railSearch()).not.toHaveAttribute("data-active");
    expect(screen.getByTestId("dim")).toHaveAttribute("data-visible", "false");
  });

  it("rail icon focuses the field, marks it active, lights the rail entry and dims the page", async () => {
    const user = userEvent.setup();
    renderShell();
    expect(railHome()).toHaveAttribute("aria-current", "page");

    await user.click(railSearch());

    expect(field()).toHaveFocus();
    expect(pill()).toHaveAttribute("data-active", "true");
    expect(railSearch()).toHaveAttribute("data-active", "true");
    expect(screen.getByRole("navigation", { name: "Main navigation" }))
      .toHaveAttribute("data-search-open", "true");
    expect(screen.getByTestId("dim")).toHaveAttribute("data-visible", "true");

    // Typing works immediately.
    await user.keyboard("seasons");
    expect(field()).toHaveValue("seasons");
  });

  it("clicking the rail icon again keeps focus and the typed text", async () => {
    const user = userEvent.setup();
    renderShell();
    await user.click(railSearch());
    await user.keyboard("qa");

    await user.click(railSearch());

    expect(field()).toHaveFocus();
    expect(field()).toHaveValue("qa");
    expect(pill()).toHaveAttribute("data-active", "true");
  });

  it("Escape closes search and returns focus to the rail entry", async () => {
    const user = userEvent.setup();
    renderShell();
    await user.click(railSearch());
    await user.keyboard("qa");

    await user.keyboard("{Escape}");

    expect(railSearch()).toHaveFocus();
    expect(pill()).toHaveAttribute("data-active", "false");
    expect(railSearch()).not.toHaveAttribute("data-active");
    expect(screen.getByTestId("dim")).toHaveAttribute("data-visible", "false");
    // The text is kept for next time.
    expect(field()).toHaveValue("qa");
  });

  it("Tab into the field shows the active state; Escape returns focus to the previous control", async () => {
    const user = userEvent.setup();
    renderShell();
    const hero = screen.getByRole("button", { name: "Hero play" });
    hero.focus();

    await user.tab();
    expect(field()).toHaveFocus();
    expect(pill()).toHaveAttribute("data-active", "true");

    await user.keyboard("{Escape}");
    expect(hero).toHaveFocus();
  });

  it("Ctrl+K focuses the field from anywhere and Escape returns there", async () => {
    const user = userEvent.setup();
    renderShell();
    const hero = screen.getByRole("button", { name: "Hero play" });
    hero.focus();

    await user.keyboard("{Control>}k{/Control}");
    expect(field()).toHaveFocus();
    expect(pill()).toHaveAttribute("data-active", "true");

    await user.keyboard("{Escape}");
    expect(hero).toHaveFocus();
  });

  it("leaving the field by clicking elsewhere clears the active state", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderShell();
    await user.click(field());
    expect(pill()).toHaveAttribute("data-active", "true");

    await user.click(screen.getByRole("button", { name: "Hero play" }));
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(pill()).toHaveAttribute("data-active", "false");
    expect(railSearch()).not.toHaveAttribute("data-active");
  });
});
