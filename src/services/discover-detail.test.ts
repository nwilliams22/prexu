import { getTmdbDiscoverTitle } from "./discover-detail";
import { getTmdbMovieDetail, getTmdbTvDetail, isTmdbAvailable } from "./tmdb";

vi.mock("./tmdb", () => ({
  isTmdbAvailable: vi.fn(async () => true),
  getTmdbMovieDetail: vi.fn(async () => ({
    title: "An Original", release_date: "1982-09-26", overview: "Original story", tagline: "",
    genres: [{ name: "Action" }], poster_path: "/poster.jpg", backdrop_path: null,
    runtime: 95, vote_average: 7, status: "Released", credits: { cast: [], crew: [] },
  })),
  getTmdbTvDetail: vi.fn(async () => ({
    name: "A Remake", first_air_date: "2008-09-24", overview: "New story", tagline: "",
    genres: [], poster_path: null, backdrop_path: null, number_of_seasons: 1, number_of_episodes: 18,
    vote_average: 6, status: "Ended", credits: { cast: [], crew: [] },
  })),
  getTmdbImageUrl: (path: string | null) => path ? `https://image.tmdb.org${path}` : null,
}));
beforeEach(() => { vi.clearAllMocks(); vi.mocked(isTmdbAvailable).mockResolvedValue(true); });
it("preserves legacy movie details and request identity", async () => {
  expect(await getTmdbDiscoverTitle(10, "movie")).toMatchObject({
    title: "An Original", year: "1982", type: "movie", tmdbId: 10,
    runtime: 95, posterPath: "/poster.jpg", genres: ["Action"],
  });
  expect(getTmdbMovieDetail).toHaveBeenCalledWith(10);
});
it("preserves legacy TV details and request identity", async () => {
  expect(await getTmdbDiscoverTitle(20, "tv")).toMatchObject({
    title: "A Remake", year: "2008", type: "tv", tmdbId: 20, seasons: 1, episodes: 18,
  });
  expect(getTmdbTvDetail).toHaveBeenCalledWith(20);
});
it("reports unavailable legacy details instead of claiming a missing title", async () => {
  vi.mocked(isTmdbAvailable).mockResolvedValue(false);
  await expect(getTmdbDiscoverTitle(20, "tv")).rejects.toThrow("relay");
  expect(getTmdbTvDetail).not.toHaveBeenCalled();
});
