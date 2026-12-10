import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { PlexMediaItem } from "../types/library";

const mockGetItemFileInfo = vi.fn();
vi.mock("../services/plex-library", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/plex-library")>()),
  getItemFileInfo: (...args: unknown[]) => mockGetItemFileInfo(...args),
}));
vi.mock("../services/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), trace: vi.fn() },
}));
let isAdmin = false;
vi.mock("./useAuth", () => ({
  useAuth: () => ({
    server: { uri: "https://plex.test", accessToken: "tok" },
    activeUser: { isAdmin },
  }),
}));
vi.mock("./useDownloads", () => ({
  useDownloads: () => ({ isDownloaded: () => false, isDownloading: () => false, queueDownload: vi.fn() }),
}));
vi.mock("./useToast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { useMediaContextMenu } from "./useMediaContextMenu";

function Harness({ item }: { item: PlexMediaItem }) {
  const { openContextMenu, overlays } = useMediaContextMenu({ showAddToPlaylist: false });
  return (
    <>
      <button onContextMenu={(e) => openContextMenu(e, item)}>target</button>
      {overlays}
    </>
  );
}

function makeItem(type: string): PlexMediaItem {
  return {
    ratingKey: "7",
    key: "/library/metadata/7",
    type,
    title: "Item",
    summary: "",
    thumb: "",
    art: "",
    addedAt: 0,
    updatedAt: 0,
  };
}

function menuLabels() {
  return screen.getAllByRole("menuitem").map((m) => m.textContent);
}

describe("useMediaContextMenu — File Info / Open Details", () => {
  beforeEach(() => {
    isAdmin = false;
    mockGetItemFileInfo.mockReset();
  });

  it.each(["movie", "episode"])("offers File Info and Open Details for a %s, never Get Info", (type) => {
    render(<MemoryRouter><Harness item={makeItem(type)} /></MemoryRouter>);
    fireEvent.contextMenu(screen.getByText("target"));
    const labels = menuLabels();
    expect(labels).toContain("File Info");
    expect(labels).toContain("Open Details");
    expect(labels).not.toContain("Get Info");
    expect(labels.indexOf("File Info")).toBeLessThan(labels.indexOf("Open Details"));
  });

  it("offers only Open Details for a show (no file of its own)", () => {
    render(<MemoryRouter><Harness item={makeItem("show")} /></MemoryRouter>);
    fireEvent.contextMenu(screen.getByText("target"));
    expect(menuLabels()).not.toContain("File Info");
    expect(menuLabels()).toContain("Open Details");
  });

  it("File Info opens the file info dialog for a non-admin user", async () => {
    mockGetItemFileInfo.mockResolvedValue({ ...makeItem("movie"), Media: [] });
    render(<MemoryRouter><Harness item={makeItem("movie")} /></MemoryRouter>);
    fireEvent.contextMenu(screen.getByText("target"));
    fireEvent.click(screen.getByRole("menuitem", { name: "File Info" }));
    expect(await screen.findByRole("dialog", { name: /File info — Item/ })).toBeInTheDocument();
    expect(mockGetItemFileInfo).toHaveBeenCalledWith("https://plex.test", "tok", "7", expect.any(AbortSignal));
  });
});
