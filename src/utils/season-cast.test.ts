import { describe, it, expect } from "vitest";
import {
  collectEpisodeRoles,
  initialSeasonCast,
  refinedSeasonCast,
  isSingleSeasonPage,
} from "./season-cast";
import type { PlexMediaItem, PlexRole, PlexSeason, PlexShow } from "../types/library";

// The shape Plex really returns in /library/metadata/{season}/children:
// a few roles per episode, each only a name (see BAD-711).
const trimmed = (...names: string[]) => ({ Role: names.map((tag) => ({ tag }) as PlexRole) });

const showCast: PlexRole[] = [
  { tag: "Pierce Brosnan", role: "Mike Noonan", thumb: "https://img/pb.jpg" },
  { tag: "Melissa George", role: "Mattie Devore", thumb: "https://img/mg.jpg" },
  { tag: "Annabeth Gish", role: "Jo Noonan", thumb: "https://img/ag.jpg" },
  { tag: "Anika Noni Rose", role: "Sara Tidwell", thumb: "https://img/anr.jpg" },
  { tag: "Jason Priestley", role: "Sid Noonan" },
];

describe("initialSeasonCast", () => {
  it("never leaves trimmed episode names as the whole cast when the show has one", () => {
    const cast = initialSeasonCast(
      [trimmed("Pierce Brosnan", "Melissa George", "Annabeth Gish"), trimmed("Pierce Brosnan")],
      showCast,
    );
    expect(cast.map((r) => r.tag)).toEqual([
      "Pierce Brosnan",
      "Melissa George",
      "Annabeth Gish",
      "Anika Noni Rose",
      "Jason Priestley",
    ]);
    // Photos and character names come from the show's entry for the same person.
    expect(cast[0]).toMatchObject({ role: "Mike Noonan", thumb: "https://img/pb.jpg" });
    expect(cast.every((r) => r.role)).toBe(true);
  });

  it("keeps the season's people first so an anthology season leads with its own cast", () => {
    const cast = initialSeasonCast([trimmed("Anika Noni Rose")], showCast);
    expect(cast[0]).toMatchObject({ tag: "Anika Noni Rose", role: "Sara Tidwell" });
    expect(cast).toHaveLength(showCast.length);
  });

  it("keeps a person the show cast does not list (a guest) as a name", () => {
    const cast = initialSeasonCast([trimmed("Guest Star", "Pierce Brosnan")], showCast);
    expect(cast[0]).toEqual({ tag: "Guest Star" });
    expect(cast[1]).toMatchObject({ tag: "Pierce Brosnan", thumb: "https://img/pb.jpg" });
  });

  it("falls back to the episode names when the show has no cast", () => {
    expect(initialSeasonCast([trimmed("A", "B"), trimmed("B", "C")], undefined)).toEqual([
      { tag: "A" },
      { tag: "B" },
      { tag: "C" },
    ]);
    expect(initialSeasonCast([trimmed("A")], [])).toEqual([{ tag: "A" }]);
  });

  it("returns the show cast when the episode list has no roles at all", () => {
    expect(initialSeasonCast([{}, { Role: [] }], showCast)).toEqual(showCast);
  });

  it("is empty when nobody has a cast", () => {
    expect(initialSeasonCast([{}], undefined)).toEqual([]);
  });
});

describe("refinedSeasonCast", () => {
  it("anthology: lists only this season's people, in order of appearance", () => {
    const full = [
      { Role: [{ tag: "Anika Noni Rose", role: "Sara Tidwell", thumb: "https://img/anr.jpg" }] },
      {
        Role: [
          { tag: "Anika Noni Rose", role: "Sara Tidwell", thumb: "https://img/anr.jpg" },
          { tag: "Jason Priestley", role: "Sid Noonan" },
        ],
      },
    ];
    const cast = refinedSeasonCast(full, showCast);
    expect(cast?.map((r) => r.tag)).toEqual(["Anika Noni Rose", "Jason Priestley"]);
  });

  it("fills a missing photo or character name from the show", () => {
    const cast = refinedSeasonCast([{ Role: [{ tag: "Melissa George", role: "" }] }], showCast);
    expect(cast).toEqual([
      expect.objectContaining({ tag: "Melissa George", role: "Mattie Devore", thumb: "https://img/mg.jpg" }),
    ]);
  });

  it("keeps a person with no photo anywhere photo-less (rendered as initials)", () => {
    const cast = refinedSeasonCast([{ Role: [{ tag: "Jason Priestley", role: "Sid Noonan" }] }], showCast);
    expect(cast?.[0]?.thumb).toBeUndefined();
  });

  it("returns null when the full metadata has no cast, so the initial list stays", () => {
    expect(refinedSeasonCast([{}, { Role: [] }], showCast)).toBeNull();
  });
});

describe("collectEpisodeRoles", () => {
  it("dedupes by name and skips nameless entries", () => {
    expect(collectEpisodeRoles([trimmed("A", ""), trimmed("A", "B")]).map((r) => r.tag)).toEqual(["A", "B"]);
  });
});

describe("isSingleSeasonPage", () => {
  const season = { type: "season", ratingKey: "s1" } as PlexMediaItem;
  const show = { type: "show", ratingKey: "1" } as PlexShow;
  const one = [{ ratingKey: "s1" }] as PlexSeason[];
  const two = [{ ratingKey: "s1" }, { ratingKey: "s2" }] as PlexSeason[];

  it("is true only for a season of a show with exactly one season", () => {
    expect(isSingleSeasonPage(season, show, one)).toBe(true);
    expect(isSingleSeasonPage(season, show, two)).toBe(false);
    expect(isSingleSeasonPage(season, null, one)).toBe(false);
    expect(isSingleSeasonPage(show, show, one)).toBe(false);
    expect(isSingleSeasonPage(null, show, one)).toBe(false);
  });
});
