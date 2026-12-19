import { render, screen, act, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import ActorDetail from "./ActorDetail";

const mockTmdb = vi.fn();
const mockPlex = vi.fn();
const mockCollaborators = vi.fn();
const mockPlexPerson = vi.fn();

vi.mock("../hooks/useTmdbPersonData", () => ({
  useTmdbPersonData: (...args: unknown[]) => mockTmdb(...args),
}));
vi.mock("../hooks/usePlexActorMedia", () => ({
  usePlexActorMedia: (...args: unknown[]) => mockPlex(...args),
}));
vi.mock("../hooks/usePlexPersonData", () => ({
  usePlexPersonData: (...args: unknown[]) => mockPlexPerson(...args),
}));
vi.mock("../hooks/useFrequentCollaborators", () => ({
  useFrequentCollaborators: (...args: unknown[]) => mockCollaborators(...args),
}));
vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({ server: { uri: "https://server:32400", accessToken: "tok" }, authToken: "acct" }),
}));
vi.mock("../hooks/useScrollRestoration", () => ({
  useScrollRestoration: () => {},
}));
vi.mock("../services/plex-library", () => ({
  getImageUrl: (_uri: string, _tok: string, path: string) => (path ? `transcode:${path}` : ""),
}));

function Destination() { return <div data-testid="destination">{useLocation().pathname}</div>; }

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/actor/Some%20Actor"]}>
      <Routes>
        <Route path="/actor/:actorName" element={<ActorDetail />} />
        <Route path="*" element={<Destination />} />
      </Routes>
    </MemoryRouter>,
  );
}

const EMPTY_PLEX = {
  movies: [],
  shows: [],
  serverItemMap: new Map(),
  serverIdMap: new Map(),
  isLoading: false,
  error: null,
};

const EMPTY_PLEX_PERSON = { person: null, credits: [], isLoading: false };

const EMPTY_TMDB = {
  personDetail: null,
  credits: [],
  knownFor: [],
  isLoading: false,
  unavailable: false,
};

describe("ActorDetail loading/error/retry (prexu-0szx.17)", () => {
  beforeEach(() => {
    mockCollaborators.mockReturnValue([]);
    mockTmdb.mockReset();
    mockPlex.mockReset();
    mockPlexPerson.mockReset();
    mockPlexPerson.mockReturnValue(EMPTY_PLEX_PERSON);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows an ErrorState with a Retry button when the server query fails", () => {
    mockTmdb.mockReturnValue(EMPTY_TMDB);
    mockPlex.mockReturnValue({ ...EMPTY_PLEX, error: "Failed to load server media" });

    renderPage();

    expect(screen.getByText("Failed to load server media")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("remounts the data hooks (forcing a full refetch) when Retry is clicked", async () => {
    mockTmdb.mockReturnValue(EMPTY_TMDB);
    mockPlex.mockReturnValue({ ...EMPTY_PLEX, error: "boom" });

    renderPage();
    const callsBefore = mockTmdb.mock.calls.length;

    act(() => {
      screen.getByRole("button", { name: /retry/i }).click();
    });

    await waitFor(() => {
      expect(mockTmdb.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });

  it("does not show the loading skeleton before the pre-show delay elapses", () => {
    vi.useFakeTimers();
    mockTmdb.mockReturnValue({ ...EMPTY_TMDB, isLoading: true });
    mockPlex.mockReturnValue(EMPTY_PLEX);

    const { container } = renderPage();
    act(() => {
      vi.advanceTimersByTime(149);
    });
    expect(container.querySelectorAll(".shimmer").length).toBe(0);
  });

  it("shows the loading skeleton once the pre-show delay elapses while still loading", () => {
    vi.useFakeTimers();
    mockTmdb.mockReturnValue(EMPTY_TMDB);
    mockPlex.mockReturnValue({ ...EMPTY_PLEX, isLoading: true });

    const { container } = renderPage();
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(container.querySelectorAll(".shimmer").length).toBeGreaterThan(0);
  });
});

const MOVIE = {
  ratingKey: "101",
  key: "/library/metadata/101",
  type: "movie",
  title: "Server Movie",
  summary: "",
  thumb: "/t/101",
  art: "",
  addedAt: 0,
  updatedAt: 0,
  year: 2020,
  guid: "plex://movie/abc123",
};
const SHOW = { ...MOVIE, ratingKey: "202", type: "show", title: "Server Show", guid: "plex://show/def456" };

function plexWithServerItems() {
  return {
    ...EMPTY_PLEX,
    movies: [MOVIE],
    shows: [SHOW],
    serverItemMap: new Map([
      ["server movie", MOVIE],
      ["server show", SHOW],
    ]),
    serverIdMap: new Map([
      ["abc123", MOVIE],
      ["def456", SHOW],
    ]),
  };
}

describe("ActorDetail without a relay (BAD-645)", () => {
  beforeEach(() => {
    mockCollaborators.mockReturnValue([]);
    mockTmdb.mockReset();
    mockPlex.mockReset();
    mockPlexPerson.mockReset();
  });

  it("renders the on-server rows and a muted note when no person details exist", () => {
    mockTmdb.mockReturnValue({ ...EMPTY_TMDB, unavailable: true });
    mockPlex.mockReturnValue(plexWithServerItems());
    mockPlexPerson.mockReturnValue(EMPTY_PLEX_PERSON);

    renderPage();

    expect(screen.getByText("Movies on Server (1)")).toBeInTheDocument();
    expect(screen.getByText("TV Shows on Server (1)")).toBeInTheDocument();
    expect(screen.getAllByText("Server Movie").length).toBeGreaterThan(0);
    expect(screen.getByTestId("actor-details-unavailable")).toHaveTextContent(
      "More details unavailable.",
    );
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/relay|https?:\/\//i);
  });

  it("puts the first on-server title's art behind the hero, and none without art (BAD-664)", () => {
    mockTmdb.mockReturnValue({ ...EMPTY_TMDB, unavailable: true });
    mockPlexPerson.mockReturnValue(EMPTY_PLEX_PERSON);
    mockPlex.mockReturnValue(plexWithServerItems());
    const { unmount } = renderPage();
    expect(screen.queryByTestId("actor-backdrop")).toBeNull();
    unmount();

    const withArt = plexWithServerItems();
    withArt.shows = [{ ...SHOW, art: "/art/202" }];
    mockPlex.mockReturnValue(withArt);
    renderPage();
    const backdrop = screen.getByTestId("actor-backdrop");
    expect(backdrop.getAttribute("src")).toContain("/art/202");
    expect(screen.getByRole("complementary", { name: "Facts" })).toBeInTheDocument();
  });

  it("shows Plex's bio, birth details and filmography with on-server matches by guid", () => {
    mockTmdb.mockReturnValue({ ...EMPTY_TMDB, unavailable: true });
    mockPlex.mockReturnValue(plexWithServerItems());
    mockPlexPerson.mockReturnValue({
      person: {
        id: "p1",
        name: "Some Actor",
        summary: "An actor from Plex metadata.",
        bornAt: "1988-05-16",
        diedAt: null,
        birthPlace: "Washington, D.C.",
        knownFor: "Acting",
        thumb: "https://metadata-static.plex.tv/p.jpg",
      },
      credits: [
        { id: "abc123", title: "Renamed On Plex", type: "movie", year: 2020, role: "Lead", thumb: null, ratingCount: 10 },
        { id: "zzz", title: "Not Here", type: "movie", year: 2018, role: "Guest", thumb: null, ratingCount: 5 },
      ],
      isLoading: false,
    });

    renderPage();

    expect(screen.getByText("An actor from Plex metadata.")).toBeInTheDocument();
    expect(screen.getByText(/Washington, D\.C\./)).toBeInTheDocument();
    const film = within(screen.getByText("Filmography").parentElement!);
    // Matched by Plex id even though the title differs: clickable, badged.
    const matched = film.getByText("Renamed On Plex").closest("[role=button]");
    expect(matched).not.toBeNull();
    expect(matched).toHaveTextContent("On Server");
    // Off-server Plex credits remain navigable without TMDb.
    const missing = film.getByText("Not Here").closest("[role=button]");
    expect(missing).not.toBeNull();
    expect(screen.queryByTestId("actor-details-unavailable")).toBeNull();
    expect(screen.getByRole("img", { name: "Some Actor" })).toHaveAttribute(
      "src",
      // Through the server's photo transcoder, like role-tag thumbs.
      "transcode:https://metadata-static.plex.tv/p.jpg",
    );
  });

  it("starts the server query without waiting for TMDb", () => {
    mockTmdb.mockReturnValue({ ...EMPTY_TMDB, isLoading: true });
    mockPlex.mockReturnValue(plexWithServerItems());
    mockPlexPerson.mockReturnValue(EMPTY_PLEX_PERSON);

    renderPage();

    expect(screen.getByText("Movies on Server (1)")).toBeInTheDocument();
  });
});

describe("ActorDetail first-visit latency (BAD-712)", () => {
  const PERSON_WITH_CREDITS = {
    person: null,
    credits: [
      { id: "zzz", title: "Voice Role", type: "movie", year: 2018, role: "Voice", thumb: null, ratingCount: 5 },
    ],
    isLoading: false,
  };

  beforeEach(() => {
    mockCollaborators.mockReturnValue([]);
    mockTmdb.mockReset();
    mockPlex.mockReset();
    mockPlexPerson.mockReset();
  });

  const extraTitlesReadyArg = () => mockPlex.mock.calls.at(-1)?.[4];

  it("starts the follow-up title searches from Plex credits while TMDb is still loading", () => {
    mockTmdb.mockReturnValue({ ...EMPTY_TMDB, isLoading: true });
    mockPlex.mockReturnValue(plexWithServerItems());
    mockPlexPerson.mockReturnValue(PERSON_WITH_CREDITS);

    renderPage();

    expect(mockPlex.mock.calls.at(-1)?.[3]).toEqual(["Voice Role"]);
    expect(extraTitlesReadyArg()).toBe(true);
  });

  it("waits for TMDb only when Plex has no filmography to search with", () => {
    mockTmdb.mockReturnValue({ ...EMPTY_TMDB, isLoading: true });
    mockPlex.mockReturnValue(plexWithServerItems());
    mockPlexPerson.mockReturnValue(EMPTY_PLEX_PERSON);

    renderPage();

    expect(extraTitlesReadyArg()).toBe(false);
  });

  it("does not start the title searches before the Plex person lookup answers", () => {
    mockTmdb.mockReturnValue({ ...EMPTY_TMDB, unavailable: true });
    mockPlex.mockReturnValue(plexWithServerItems());
    mockPlexPerson.mockReturnValue({ ...EMPTY_PLEX_PERSON, isLoading: true });

    renderPage();

    expect(extraTitlesReadyArg()).toBe(false);
  });

  it("shows the cast-card photo at once and keeps it when the Plex person photo arrives", () => {
    mockTmdb.mockReturnValue({ ...EMPTY_TMDB, isLoading: true });
    mockPlex.mockReturnValue(plexWithServerItems());
    mockPlexPerson.mockReturnValue({ ...EMPTY_PLEX_PERSON, isLoading: true });

    const { rerender } = render(
      <MemoryRouter
        initialEntries={[{ pathname: "/actor/Some%20Actor", state: { thumb: "/library/metadata/9/thumb" } }]}
      >
        <Routes>
          <Route path="/actor/:actorName" element={<ActorDetail />} />
        <Route path="*" element={<Destination />} />
        </Routes>
      </MemoryRouter>,
    );
    const photo = () => screen.getByRole("img", { name: "Some Actor" });
    expect(photo()).toHaveAttribute("src", "transcode:/library/metadata/9/thumb");

    mockPlexPerson.mockReturnValue({
      ...EMPTY_PLEX_PERSON,
      person: {
        id: "p1", name: "Some Actor", summary: null, bornAt: null, diedAt: null,
        birthPlace: null, knownFor: "Acting", thumb: "https://metadata-static.plex.tv/p.jpg",
      },
    });
    rerender(
      <MemoryRouter
        initialEntries={[{ pathname: "/actor/Some%20Actor", state: { thumb: "/library/metadata/9/thumb" } }]}
      >
        <Routes>
          <Route path="/actor/:actorName" element={<ActorDetail />} />
        <Route path="*" element={<Destination />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(photo()).toHaveAttribute("src", "transcode:/library/metadata/9/thumb");
  });
});


describe("Plex credit navigation", () => {
  beforeEach(() => {
    mockCollaborators.mockReturnValue([]);
    mockTmdb.mockReturnValue({ ...EMPTY_TMDB, unavailable: true, isLoading: true });
    mockPlex.mockReturnValue(plexWithServerItems());
  });

  for (const surface of ["Known For", "Filmography"]) {
    for (const owned of [true, false]) {
      it(`${surface} opens ${owned ? "library" : "Plex details"} while relay never answers`, () => {
        mockPlexPerson.mockReturnValue({ ...EMPTY_PLEX_PERSON, credits: [{
          id: owned ? "abc123" : "remake", title: "Server Movie", type: "movie",
          year: owned ? 2020 : 2025, role: "Lead", thumb: "https://example.test/poster.jpg", ratingCount: 10,
        }] });
        renderPage();
        const heading = screen.getByText(surface);
        const section = surface === "Known For" ? heading.parentElement!.parentElement! : heading.parentElement!;
        const card = within(section).getByText("Server Movie").closest("[role=button]")!;
        act(() => { (card as HTMLElement).click(); });
        expect(screen.getByTestId("destination")).toHaveTextContent(owned ? "/item/101" : "/discover/plex/movie/remake");
      });
    }
  }
});


it("does not feature an off-server remake as the original's Top Rated Role", () => {
  mockCollaborators.mockReturnValue([]);
  mockPlex.mockReturnValue(plexWithServerItems());
  mockPlexPerson.mockReturnValue(EMPTY_PLEX_PERSON);
  mockTmdb.mockReturnValue({ ...EMPTY_TMDB, credits: [{
    id: 1, title: "Server Movie", media_type: "movie", release_date: "2025-01-01",
    character: "Remake Lead", vote_average: 9,
  }] });
  renderPage();
  expect(screen.queryByText("Top Rated Role")).not.toBeInTheDocument();
});
