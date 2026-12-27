import React, { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Sidebar from "./Sidebar";
import { DownloadsProvider } from "../hooks/useDownloads";
import type { DownloadsContextValue } from "../hooks/useDownloads";
import type { DownloadItem } from "../types/downloads";

// ── Mocks ──
//
// useDownloads is intentionally NOT mocked: the test drives the REAL
// DownloadsContext via DownloadsProvider so the download-count subscription
// (extracted into an isolated child in prexu-9f4s.1) is genuinely exercised.
// Its service dependencies are stubbed so importing the real module is inert.
vi.mock("../services/downloads", () => ({
  startDownload: vi.fn(),
  cancelDownload: vi.fn(),
  deleteDownload: vi.fn(),
}));
vi.mock("../services/storage", () => ({
  getDownloadItems: vi.fn(() => Promise.resolve([])),
  saveDownloadItems: vi.fn(),
}));

const mockServer = { uri: "https://plex.test", accessToken: "tok", name: "Server" };
vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({ server: mockServer }),
}));

// useLibrary is called exactly once per Sidebar render (and by nothing else in
// this tree), so its call count is a faithful proxy for Sidebar's own render
// count. Written as a plain function so Vitest's restoreMocks can't reset it.
const mockRenderCounts = { sidebar: 0 };
const mockSections: unknown[] = [];
vi.mock("../hooks/useLibrary", () => ({
  useLibrary: () => {
    mockRenderCounts.sidebar++;
    return { sections: mockSections, isLoading: false };
  },
}));

const mockUnread = { count: 0 };
vi.mock("../hooks/useContentRequests", () => ({
  useContentRequests: () => ({ unreadCount: mockUnread.count }),
}));

vi.mock("../hooks/useServerHealth", () => ({
  useServerHealth: () => ({ status: "online", latencyMs: 12 }),
}));

vi.mock("../hooks/useBreakpoint", () => ({
  useBreakpoint: () => "desktop",
  isTabletOrBelow: () => false,
}));

vi.mock("../services/plex-library", () => ({
  scanLibrary: vi.fn(),
  refreshLibraryMetadata: vi.fn(),
  emptyLibraryTrash: vi.fn(),
}));

vi.mock("./LibraryIcon", () => ({ default: () => <span data-testid="library-icon" /> }));
vi.mock("./ContextMenu", () => ({ default: () => <div data-testid="context-menu" /> }));
vi.mock("./UpdateNotification", () => ({ default: () => <div data-testid="update-notification" /> }));
vi.mock("./ServerHealthBadge", () => ({ default: () => <div data-testid="server-health-badge" /> }));
vi.mock("./NewBadge", () => ({ default: () => <span data-testid="new-badge" /> }));

// Stable prop identities so React.memo(Sidebar) can bail out on an unrelated
// parent re-render — inline closures here would themselves defeat the memo.
const noop = () => {};
const emptySet = new Set<string>();

function makeDownload(overrides: Partial<DownloadItem> = {}): DownloadItem {
  return {
    ratingKey: "1",
    title: "Movie",
    subtitle: "2020",
    type: "movie",
    thumb: "/t",
    partKey: "/p",
    fileName: "f.mkv",
    fileSize: 1000,
    serverUri: "https://plex.test",
    status: "downloading",
    bytesDownloaded: 0,
    ...overrides,
  };
}

function makeDownloadsValue(downloads: DownloadItem[]): DownloadsContextValue {
  return {
    downloads,
    isDownloaded: () => false,
    isDownloading: () => false,
    getDownload: () => undefined,
    queueDownload: vi.fn(),
    cancelDownload: vi.fn(),
    deleteDownload: vi.fn(),
    retryDownload: vi.fn(),
  };
}

// A byte-progress tick mints a NEW downloads array (and thus a new context
// value) while leaving the active count unchanged — exactly the churn Sidebar
// must be insulated from.
function Harness({ initial }: { initial: DownloadItem[] }) {
  const [downloads, setDownloads] = useState(initial);
  return (
    <>
      <button
        data-testid="progress-tick"
        onClick={() =>
          setDownloads((prev) =>
            prev.map((d) => ({ ...d, bytesDownloaded: d.bytesDownloaded + 1 })),
          )
        }
      >
        tick
      </button>
      <DownloadsProvider value={makeDownloadsValue(downloads)}>
        <Sidebar
          collapsed={false}
          onToggle={noop}
          newSections={emptySet}
          onMarkSectionSeen={noop}
        />
      </DownloadsProvider>
    </>
  );
}

describe("Sidebar — downloads subscription isolation (prexu-9f4s.1)", () => {
  beforeEach(() => {
    mockRenderCounts.sidebar = 0;
  });

  it("does not re-render Sidebar on a byte-progress update that leaves the count unchanged", () => {
    render(
      <MemoryRouter>
        <Harness initial={[makeDownload({ status: "downloading", bytesDownloaded: 0 })]} />
      </MemoryRouter>,
    );

    const afterMount = mockRenderCounts.sidebar;
    expect(afterMount).toBeGreaterThan(0);
    // The isolated badge reflects the single active download.
    expect(screen.getByText("1")).toBeInTheDocument();

    // Two byte-progress ticks: new downloads array each time, count stays 1.
    fireEvent.click(screen.getByTestId("progress-tick"));
    fireEvent.click(screen.getByTestId("progress-tick"));

    // Sidebar's body must NOT have re-run — the churn is confined to the
    // isolated DownloadCountBadge child.
    expect(mockRenderCounts.sidebar).toBe(afterMount);
    expect(screen.getByText("1")).toBeInTheDocument();
  });

  it("shows no badge when there are no active downloads", () => {
    render(
      <MemoryRouter>
        <Harness initial={[makeDownload({ status: "complete" })]} />
      </MemoryRouter>,
    );
    expect(screen.queryByText("1")).not.toBeInTheDocument();
  });
});

describe("Sidebar — icon rail (BAD-662)", () => {
  function renderRail(opts: { collapsed?: boolean; path?: string; newKeys?: string[] } = {}) {
    return render(
      <MemoryRouter initialEntries={[opts.path ?? "/"]}>
        <DownloadsProvider value={makeDownloadsValue([])}>
          <Sidebar
            collapsed={opts.collapsed ?? true}
            onToggle={noop}
            newSections={new Set(opts.newKeys ?? [])}
            onMarkSectionSeen={noop}
            footer={<button type="button">footer-slot</button>}
          />
        </DownloadsProvider>
      </MemoryRouter>,
    );
  }

  beforeEach(() => {
    mockSections.length = 0;
    mockSections.push(
      { key: "1", title: "Movies", type: "movie" },
      { key: "2", title: "TV Shows", type: "show" },
    );
    mockUnread.count = 0;
  });

  it("is a <nav class=rail> whose icon buttons all have accessible names", () => {
    renderRail();
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(nav).toHaveClass("rail");
    expect(nav).toHaveAttribute("data-expanded", "false");
    for (const name of ["Prexu home", "Home", "Search", "Playlists", "Downloads", "Requests", "Movies", "TV Shows", "Settings", "Expand navigation"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "footer-slot" })).toBeInTheDocument();
  });

  it("marks the active route with aria-current", () => {
    renderRail({ path: "/library/2" });
    expect(screen.getByRole("button", { name: "TV Shows" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Home" })).not.toHaveAttribute("aria-current");
  });

  it("keeps Settings active on settings sub-pages", () => {
    renderRail({ path: "/settings/appearance" });
    expect(screen.getByRole("button", { name: "Settings" })).toHaveAttribute("aria-current", "page");
  });

  it("shows the new-content dot on the collapsed rail and names it", () => {
    renderRail({ newKeys: ["1"] });
    expect(screen.getByRole("button", { name: "Movies, new content" })).toBeInTheDocument();
    expect(screen.getAllByTestId("rail-new-dot")).toHaveLength(1);
  });

  it("puts the unread request count on the Requests icon", () => {
    mockUnread.count = 3;
    renderRail();
    expect(screen.getByRole("button", { name: "Requests, 3 unread" })).toBeInTheDocument();
    expect(screen.getByTestId("request-unread-badge")).toHaveTextContent("3");
  });

  it("shows a tooltip with the label on hover when collapsed", () => {
    renderRail();
    fireEvent.pointerOver(screen.getByRole("button", { name: "Playlists" }));
    expect(document.querySelector(".rail-tooltip")).toHaveTextContent("Playlists");
  });

  it("hides the tooltip when the pointer moves to a part of the rail with no entry", () => {
    renderRail();
    fireEvent.pointerOver(screen.getByRole("button", { name: "Playlists" }));
    expect(document.querySelector(".rail-tooltip")).not.toBeNull();
    fireEvent.pointerOver(screen.getByRole("separator"));
    expect(document.querySelector(".rail-tooltip")).toBeNull();
  });

  it("hides the tooltip when the window loses focus", () => {
    renderRail();
    fireEvent.pointerOver(screen.getByRole("button", { name: "Playlists" }));
    expect(document.querySelector(".rail-tooltip")).not.toBeNull();
    fireEvent.blur(window);
    expect(document.querySelector(".rail-tooltip")).toBeNull();
  });

  it("shows labels and a section options button when expanded", () => {
    renderRail({ collapsed: false });
    expect(screen.getByRole("navigation", { name: "Main navigation" })).toHaveAttribute("data-expanded", "true");
    expect(screen.getByRole("button", { name: "Movies options" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Collapse navigation" })).toBeInTheDocument();
    fireEvent.pointerOver(screen.getByRole("button", { name: "Playlists" }));
    expect(document.querySelector(".rail-tooltip")).toBeNull();
  });

  it("opens the section menu on right-click of a collapsed library icon", () => {
    renderRail();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Movies" }));
    expect(screen.getByTestId("context-menu")).toBeInTheDocument();
  });
});

describe("Sidebar — short-window scroll cue (BAD-700)", () => {
  // jsdom has no layout: fake a 300px rail list whose content is 500px, with
  // library entries below the fold, and a scrollTop that actually stores.
  const scrollTops = new WeakMap<Element, number>();
  const restores: Array<() => void> = [];

  function stub<T extends object>(obj: T, key: string, desc: PropertyDescriptor) {
    const prev = Object.getOwnPropertyDescriptor(obj, key);
    Object.defineProperty(obj, key, { configurable: true, ...desc });
    restores.push(() => {
      if (prev) Object.defineProperty(obj, key, prev);
      else delete (obj as Record<string, unknown>)[key];
    });
  }

  beforeEach(() => {
    mockSections.length = 0;
    mockSections.push(
      { key: "1", title: "Movies", type: "movie" },
      { key: "2", title: "TV Shows", type: "show" },
    );
    const isList = (el: Element) => el.classList.contains("rail-scroll");
    stub(HTMLElement.prototype, "scrollTop", {
      get(this: Element) { return scrollTops.get(this) ?? 0; },
      set(this: Element, v: number) { scrollTops.set(this, Math.max(0, Math.min(200, v))); },
    });
    stub(HTMLElement.prototype, "clientHeight", { get(this: Element) { return isList(this) ? 300 : 0; } });
    stub(HTMLElement.prototype, "scrollHeight", { get(this: Element) { return isList(this) ? 500 : 0; } });
    const realRect = Element.prototype.getBoundingClientRect;
    stub(Element.prototype, "getBoundingClientRect", {
      value(this: Element) {
        if (isList(this)) return { top: 72, bottom: 372, left: 0, right: 76, width: 76, height: 300 } as DOMRect;
        const key = (this as HTMLElement).dataset?.sectionKey;
        if (key) {
          const list = this.closest(".rail-scroll")!;
          const top = 72 + 340 + Number(key) * 52 - (scrollTops.get(list) ?? 0);
          return { top, bottom: top + 48, left: 0, right: 76, width: 76, height: 48 } as DOMRect;
        }
        return realRect.call(this);
      },
    });
  });

  afterEach(() => {
    while (restores.length) restores.pop()!();
  });

  function renderAt(path: string) {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <DownloadsProvider value={makeDownloadsValue([])}>
          <Sidebar collapsed onToggle={noop} newSections={emptySet} onMarkSectionSeen={noop} />
        </DownloadsProvider>
      </MemoryRouter>,
    );
  }

  it("marks the bottom edge when more entries are below the fold", () => {
    const { container } = renderAt("/");
    const list = container.querySelector(".rail-scroll") as HTMLElement;
    expect(list).toHaveAttribute("data-more-below", "true");
    expect(list).toHaveAttribute("data-more-above", "false");
    list.scrollTop = 200;
    fireEvent.scroll(list);
    expect(list).toHaveAttribute("data-more-below", "false");
    expect(list).toHaveAttribute("data-more-above", "true");
  });

  it("shows the more-below chevron only while entries are below the fold", () => {
    const { container } = renderAt("/");
    expect(screen.getByRole("button", { name: "Scroll the rail down" })).toBeInTheDocument();
    const list = container.querySelector(".rail-scroll") as HTMLElement;
    list.scrollTop = 200;
    fireEvent.scroll(list);
    expect(screen.queryByRole("button", { name: "Scroll the rail down" })).not.toBeInTheDocument();
  });

  it("scrolls the active library entry into view", () => {
    const { container } = renderAt("/library/2");
    const list = container.querySelector(".rail-scroll") as HTMLElement;
    const entry = screen.getByRole("button", { name: "TV Shows" }).getBoundingClientRect();
    expect(list.scrollTop).toBeGreaterThan(0);
    expect(entry.bottom).toBeLessThanOrEqual(372);
    expect(entry.top).toBeGreaterThanOrEqual(72);
  });

  it("leaves the list alone when the active entry is already in view", () => {
    const { container } = renderAt("/");
    expect((container.querySelector(".rail-scroll") as HTMLElement).scrollTop).toBe(0);
  });
});
