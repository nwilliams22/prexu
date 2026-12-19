import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import DiscoverDetail from "./DiscoverDetail";
import { timedFetch } from "../services/plex-api";
import { isTmdbAvailable } from "../services/tmdb";

const submitRequest = vi.fn();
vi.mock("../hooks/useAuth", () => ({ useAuth: () => ({ authToken: "qa" }) }));
vi.mock("../hooks/useContentRequests", () => ({ useContentRequests: () => ({ submitRequest, isRelayConnected: false }) }));
vi.mock("../services/plex-api", () => ({
  getPlexTvHeaders: vi.fn(async () => ({ "X-Plex-Token": "qa" })),
  timedFetch: vi.fn(), discoverServers: vi.fn(async () => []),
}));
vi.mock("../services/tmdb", async original => ({
  ...await original<typeof import("../services/tmdb")>(),
  isTmdbAvailable: vi.fn(async () => false),
}));
function renderPage(type = "show") {
  return render(<MemoryRouter initialEntries={[`/discover/plex/${type}/remake`]}><Routes>
    <Route path="/discover/plex/:mediaType/:plexId" element={<DiscoverDetail />} />
  </Routes></MemoryRouter>);
}
function response(type = "show") {
  return { ok: true, json: async () => ({ MediaContainer: { Metadata: [{
    ratingKey: "remake", title: "Knight Rider (2008)", type, year: 2008,
    summary: "A new KITT.", Genre: [{ tag: "Action" }], Guid: [{ id: "tmdb://15655" }],
  }] } }) } as Response;
}
beforeEach(() => { vi.clearAllMocks(); vi.mocked(timedFetch).mockResolvedValue(response()); });
for (const type of ["show", "movie"]) {
  it(`loads Plex ${type} and opens exact request confirmation with no relay or TMDb`, async () => {
    vi.mocked(timedFetch).mockResolvedValue(response(type));
    const user = userEvent.setup(); renderPage(type);
    expect(await screen.findByRole("heading", { name: "Knight Rider (2008)" })).toBeInTheDocument();
    expect(screen.getByText("2008")).toBeInTheDocument();
    expect(screen.getByText("A new KITT.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: `Request this ${type}` }));
    expect(screen.getByRole("dialog", { name: "Confirm request" })).toHaveTextContent(`2008 · ${type === "show" ? "TV Show" : "Movie"}`);
    expect(screen.getByRole("status")).toHaveTextContent("Requests are unavailable");
    expect(screen.getByRole("button", { name: "Submit Request" })).toBeDisabled();
    expect(isTmdbAvailable).not.toHaveBeenCalled();
    expect(submitRequest).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
}
it("retries a failed metadata lookup", async () => {
  vi.mocked(timedFetch).mockResolvedValueOnce({ ok: false, status: 503 } as Response);
  const user = userEvent.setup(); renderPage();
  await user.click(await screen.findByRole("button", { name: /retry/i }));
  await screen.findByRole("heading", { name: "Knight Rider (2008)" });
  expect(timedFetch).toHaveBeenCalledTimes(2);
});
it("refuses a response for a different type", async () => {
  vi.mocked(timedFetch).mockResolvedValue(response("movie")); renderPage();
  await waitFor(() => expect(screen.getByText("Plex did not return the requested title.")).toBeInTheDocument());
});
it("keeps title, year and type visible when Plex has no request identifier and search is unavailable", async () => {
  vi.mocked(timedFetch).mockResolvedValue({ ok: true, json: async () => ({ MediaContainer: { Metadata: [{
    ratingKey: "remake", title: "Knight Rider (2008)", type: "show", year: 2008,
  }] } }) } as Response);
  const user = userEvent.setup(); renderPage();
  await user.click(await screen.findByRole("button", { name: "Request this show" }));
  expect(await screen.findByText("Requests aren't set up")).toBeInTheDocument();
  expect(screen.getByRole("dialog")).toHaveTextContent("Knight Rider (2008) · 2008 · TV Show");
  expect(submitRequest).not.toHaveBeenCalled();
});
