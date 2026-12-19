import { findActorServerItem } from "./actor-server-match";
import type { PlexMediaItem } from "../types/library";

const original = { title: "Knight Rider", year: 1982, type: "show", ratingKey: "1", guid: "plex://show/original" } as PlexMediaItem;
const remake = { ...original, year: 2008, ratingKey: "2", guid: "plex://show/remake" };
const movie = { ...remake, type: "movie", ratingKey: "3", guid: "plex://movie/film" };
const ids = new Map([["original", original], ["remake", remake], ["film", movie]]);
it("matches identity even if the server renamed the title", () => {
  expect(findActorServerItem(ids, [original], { title: "Other", type: "show", year: null, plexId: "original" })).toBe(original);
});
it("never substitutes an original for a remake or a movie for a show", () => {
  expect(findActorServerItem(ids, [original, movie], { title: "Knight Rider", type: "tv", year: 2008 })).toBeNull();
  expect(findActorServerItem(ids, [original, movie, remake], { title: "Knight Rider", type: "tv", year: 2008 })).toBe(remake);
});
it("requires a known year and rejects a conflicting Plex id", () => {
  expect(findActorServerItem(ids, [original], { title: "Knight Rider", type: "show", year: null })).toBeNull();
  expect(findActorServerItem(ids, [original], { title: "Knight Rider", type: "show", year: 1982, plexId: "different" })).toBeNull();
});
