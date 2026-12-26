import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyArtwork, buildEditParams, getEditableItem, metadataEditErrorMessage, parseEnumValues, saveMetadataEdits,
} from "./plex-metadata-edit";
import type { EditableItem, MetadataDraft } from "./plex-metadata-edit";
import { PlexApiError } from "./plex-library/base";

vi.mock("./storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./storage")>()),
  getClientIdentifier: vi.fn(async () => "test-client"),
}));

const URI = "https://plex.test";
type Call = { method: string; url: URL; body: unknown };
let calls: Call[];
let respond: (call: Call) => { status?: number; json?: unknown };

beforeEach(() => {
  calls = [];
  respond = () => ({});
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const call = { method: init?.method ?? "GET", url: new URL(input), body: init?.body };
    calls.push(call);
    const { status = 200, json = {} } = respond(call);
    return new Response(JSON.stringify(json), { status });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const RAW = {
  ratingKey: "7", type: "movie", title: "Old", librarySectionID: 3,
  Genre: [{ tag: "Horror" }, { tag: "Comedy" }],
  Field: [{ name: "summary", locked: true }, { name: "title", locked: false }],
  Preferences: { Setting: [
    { id: "languageOverride", label: "Language", value: "", enumValues: ":Library default|en-US:English" },
    { id: "secret", hidden: true, enumValues: "0:a" },
    { id: "freeText", value: "x" },
  ] },
};

async function load(raw: object = RAW): Promise<EditableItem> {
  respond = () => ({ json: { MediaContainer: { Metadata: [raw] } } });
  const item = await getEditableItem(URI, "tok", "7");
  calls = [];
  respond = () => ({});
  return item;
}
const draftOf = (o: EditableItem, change: Partial<MetadataDraft> = {}): MetadataDraft =>
  ({ fields: o.fields, tags: o.tags, locked: o.locked, ...change });

describe("getEditableItem", () => {
  it("reads fields, tags, locks, section and choice settings", async () => {
    const o = await load();
    expect(o.sectionId).toBe("3");
    expect(o.fields).toMatchObject({ title: "Old", titleSort: "" });
    expect(o.tags.genre).toEqual(["Horror", "Comedy"]);
    expect([...o.locked]).toEqual(["summary"]);
    expect(o.settings.map((s) => s.id)).toEqual(["languageOverride"]);
  });

  it("offers a season only the fields a season has", async () => {
    const o = await load({ ...RAW, type: "season" });
    expect(Object.keys(o.fields)).toEqual(["title", "rating", "audienceRating", "summary"]);
    expect(Object.keys(o.tags)).toEqual(["collection", "label"]);
  });

  it("rejects unsupported types and a missing section", async () => {
    await expect(load({ ...RAW, type: "artist" })).rejects.toThrow("not supported");
    await expect(load({ ...RAW, librarySectionID: undefined })).rejects.toThrow("section");
  });
});

it("parseEnumValues keeps colons in labels", () => {
  expect(parseEnumValues("1:A: B|plain")).toEqual([{ value: "1", label: "A: B" }, { value: "plain", label: "plain" }]);
});

describe("buildEditParams", () => {
  it("sends nothing when nothing changed", async () => {
    const o = await load();
    expect(buildEditParams(o, draftOf(o)).toString()).toBe("");
  });

  it("sends only the changed field, including clearing one", async () => {
    const o = await load();
    const p = buildEditParams(o, draftOf(o, { fields: { ...o.fields, title: "" }, locked: new Set(["summary", "title"]) }));
    expect(Object.fromEntries(p)).toEqual({ "title.value": "", "title.locked": "1" });
  });

  it("sends a lock change without a value", async () => {
    const o = await load();
    expect(Object.fromEntries(buildEditParams(o, draftOf(o, { locked: new Set() })))).toEqual({ "summary.locked": "0" });
  });

  it("sends the final tag list and names removed tags, keeping commas inside a tag", async () => {
    const o = await load({ ...RAW, Genre: [{ tag: "Horror" }, { tag: "Crime, True" }, { tag: "B" }] });
    const p = buildEditParams(o, draftOf(o, { tags: { ...o.tags, genre: ["Horror", "New"] }, locked: new Set(["summary", "genre"]) }));
    expect(Object.fromEntries(p)).toEqual({
      "genre[0].tag.tag": "Horror", "genre[1].tag.tag": "New",
      "genre[].tag.tag-": "Crime%2C%20True,B", "genre.locked": "1",
    });
  });
});

it("saveMetadataEdits targets one item in its section", async () => {
  const o = await load();
  await saveMetadataEdits(URI, "tok", o, new URLSearchParams({ "title.value": "A & B" }));
  expect(calls).toHaveLength(1);
  expect(calls[0]!.method).toBe("PUT");
  expect(calls[0]!.url.pathname).toBe("/library/sections/3/all");
  expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ type: "1", id: "7", "title.value": "A & B" });
});

describe("applyArtwork", () => {
  it("selects an existing image", async () => {
    await applyArtwork(URI, "tok", "7", "background", { source: "existing", id: "metadata://art/1" });
    expect(calls.map((c) => [c.method, c.url.pathname, c.url.searchParams.get("url")]))
      .toEqual([["PUT", "/library/metadata/7/art", "metadata://art/1"]]);
  });

  it.each([true, false])("uploads a file and makes sure it is selected (Plex selected it: %s)", async (selected) => {
    let uploaded = false;
    respond = (c) => {
      if (c.method === "POST") uploaded = true;
      return { json: { MediaContainer: { Metadata: [
        { ratingKey: "old", selected: !selected }, ...(uploaded ? [{ ratingKey: "upload://new", selected }] : []),
      ] } } };
    };
    const file = new Blob(["x"], { type: "image/png" });
    await applyArtwork(URI, "tok", "7", "poster", { source: "file", file, name: "p.png" });
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url.pathname).toBe("/library/metadata/7/posters");
    expect((post.body as ArrayBuffer).byteLength).toBe(1);
    const puts = calls.filter((c) => c.method === "PUT").map((c) => c.url.searchParams.get("url"));
    expect(puts).toEqual(selected ? [] : ["upload://new"]);
  });

  it("surfaces a refusal", async () => {
    respond = () => ({ status: 403 });
    const err = await applyArtwork(URI, "tok", "7", "logo", { source: "existing", id: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(PlexApiError);
    expect(metadataEditErrorMessage(err)).toContain("Only the server's owner");
  });
});
