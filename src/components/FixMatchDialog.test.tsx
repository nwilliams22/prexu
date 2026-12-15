import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FixMatchDialog from "./FixMatchDialog";
import { clearMatchCastCache } from "../services/plex-match";

vi.mock("../hooks/useFocusTrap", () => ({ useFocusTrap: vi.fn() }));
vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({
    server: { uri: "https://qa.example:32400", accessToken: "server-tok" },
    authToken: "account-tok",
  }),
}));
vi.mock("../services/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/storage")>()),
  getClientIdentifier: vi.fn(async () => "test-client"),
}));

const DARK_2013 = "plex://movie/5d7769b351dd69001fe1a85f";
const SHARKNADO = "plex://movie/5d776a3496b655001fde6841";
const DARK_2009 = "plex://movie/5d7768aa33f255001e85c791";

// Plex's own order for "Dark Skies" on the QA server: Sharknado sits
// between the two same-named films.
const SEARCH_RESULTS = [
  { guid: DARK_2013, name: "Dark Skies", year: 2013, thumb: "https://images.plex.tv/photo?a=1", summary: "Barrett family" },
  { guid: SHARKNADO, name: "Sharknado", year: 2013, thumb: "https://images.plex.tv/photo?a=2" },
  { guid: DARK_2009, name: "Dark Skies", year: 2009 },
];

const CAST: Record<string, string[]> = {
  "5d7769b351dd69001fe1a85f": ["Keri Russell", "Josh Hamilton", "Dakota Goyo", "J.K. Simmons"],
  "5d7768aa33f255001e85c791": ["Shawn Roberts", "Leslie Hope", "Sara Canning"],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

let providerAvailable = true;
let castCalls: string[] = [];

beforeEach(() => {
  clearMatchCastCache();
  providerAvailable = true;
  castCalls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/matches?")) {
        const title = new URL(url).searchParams.get("title");
        if (title === "imdb-tt2387433") {
          return json({ MediaContainer: { size: 1, SearchResult: [SEARCH_RESULTS[0]] } });
        }
        return json({ MediaContainer: { size: 3, SearchResult: SEARCH_RESULTS } });
      }
      const m = /metadata\.provider\.plex\.tv\/library\/metadata\/([0-9a-f]+)/.exec(url);
      if (m) {
        castCalls.push(m[1]);
        if (!providerAvailable) throw new TypeError("Failed to fetch");
        const id = m[1];
        const kind = "movie";
        return json({
          MediaContainer: {
            Metadata: [
              {
                guid: `plex://${kind}/${id}`,
                Role: (CAST[id] ?? []).map((tag) => ({ tag })),
              },
            ],
          },
        });
      }
      return json({}, 404);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderDialog() {
  return render(
    <FixMatchDialog ratingKey="2" currentTitle="Dark Skies" mediaType="movie" onClose={() => {}} />,
  );
}

async function searchTitle() {
  const user = userEvent.setup();
  renderDialog();
  await user.click(screen.getByRole("button", { name: "Search" }));
  return user;
}

describe("FixMatchDialog results", () => {
  it("lists exact-title matches first, keeping Plex order within each group", async () => {
    await searchTitle();
    const rows = await screen.findAllByTestId("fix-match-result");
    expect(rows.map((r) => within(r).getByRole("button").getAttribute("aria-label"))).toEqual([
      "Apply match: Dark Skies (2013)",
      "Apply match: Dark Skies (2009)",
      "Apply match: Sharknado (2013)",
    ]);
  });

  it("shows each candidate's own first three cast members by guid", async () => {
    await searchTitle();
    await waitFor(() => expect(screen.getAllByTestId("fix-match-cast")).toHaveLength(2));
    const rows = screen.getAllByTestId("fix-match-result");
    expect(within(rows[0]).getByTestId("fix-match-cast")).toHaveTextContent(
      "Cast: Keri Russell, Josh Hamilton, Dakota Goyo",
    );
    expect(within(rows[1]).getByTestId("fix-match-cast")).toHaveTextContent(
      "Cast: Shawn Roberts, Leslie Hope, Sara Canning",
    );
    // Sharknado's provider entry has no cast: the line is omitted.
    expect(within(rows[2]).queryByTestId("fix-match-cast")).toBeNull();
  });

  it("renders a poster image when Plex sent a thumb and a placeholder otherwise", async () => {
    const { container } = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const rows = await screen.findAllByTestId("fix-match-result");
    const img = rows[0].querySelector("img");
    expect(img).toHaveAttribute("src", "https://images.plex.tv/photo?a=1");
    expect(img).toHaveAttribute("alt", "");
    // Dark Skies (2009) has no thumb: slot keeps its placeholder, no <img>.
    expect(within(rows[1]).getByTestId("fix-match-poster").querySelector("img")).toBeNull();
    // A broken image drops back to the placeholder.
    fireEvent.error(img!);
    expect(within(rows[0]).getByTestId("fix-match-poster").querySelector("img")).toBeNull();
    expect(container).toBeTruthy();
  });

  it("still lists results when the cast provider is unreachable", async () => {
    providerAvailable = false;
    await searchTitle();
    expect(await screen.findAllByTestId("fix-match-result")).toHaveLength(3);
    await waitFor(() => expect(castCalls.length).toBe(3));
    expect(screen.queryByTestId("fix-match-cast")).toBeNull();
  });

  it("caches cast per guid across searches", async () => {
    const user = await searchTitle();
    await waitFor(() => expect(screen.getAllByTestId("fix-match-cast")).toHaveLength(2));
    const firstCalls = castCalls.length;
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(screen.getAllByTestId("fix-match-cast")).toHaveLength(2));
    expect(castCalls.length).toBe(firstCalls);
  });

  it("shows poster and cast in IMDb ID mode", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("button", { name: "IMDb ID" }));
    await user.type(screen.getByRole("textbox", { name: "IMDb ID" }), "tt2387433");
    await user.click(screen.getByRole("button", { name: "Search" }));
    const rows = await screen.findAllByTestId("fix-match-result");
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector("img")).not.toBeNull();
    await waitFor(() =>
      expect(within(rows[0]).getByTestId("fix-match-cast")).toHaveTextContent("Keri Russell"),
    );
  });

  it("announces the result count", async () => {
    await searchTitle();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("3 matches found"));
  });
});

it("keeps a pending match open and reports its resolved destination", async () => {
  const existingFetch = globalThis.fetch;
  let finish!: () => void;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/library/metadata/2")) return json({ MediaContainer: { librarySectionID: "1" } });
    if (url.includes("/2/match?")) {
      await new Promise<void>(resolve => { finish = resolve; });
      return json({});
    }
    if (url.endsWith("/2/refresh")) return json({});
    return existingFetch(input, init);
  }));
  const close = vi.fn();
  const applied = vi.fn();
  const user = userEvent.setup();
  render(<FixMatchDialog ratingKey="2" currentTitle="Dark Skies" mediaType="movie" onClose={close} onMatchApplied={applied} />);
  await user.click(screen.getByRole("button", { name: "Search" }));
  await user.click((await screen.findAllByRole("button", { name: /Apply match: Dark Skies/ }))[0]);
  await waitFor(() => expect(finish).toBeDefined());
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(close).not.toHaveBeenCalled();
  finish();
  await waitFor(() => expect(applied).toHaveBeenCalledWith({ ratingKey: "2", sectionId: "1" }));
});
