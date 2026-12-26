/**
 * Plex metadata editing: fields, tags, locks, artwork and per-item settings.
 *
 * Plex documents little of this API. The request shapes follow python-plexapi
 * (mixins/edit.py, mixins/resources.py, mixins/advanced_settings.py):
 * - fields and tags: PUT /library/sections/{section}/all?type&id&{f}.value&{f}.locked
 * - artwork list:    GET /library/metadata/{id}/{posters|arts|clearLogos|squareArts}
 * - artwork select:  PUT the singular path with ?url={image ratingKey}
 * - artwork upload:  POST the plural path, with ?url= or the raw image bytes
 * - item settings:   PUT /library/metadata/{id}/prefs?{setting}={value}
 */

import { cacheInvalidateWhere } from "./api-cache";
import { logger } from "./logger";
import { getServerHeaders, timedFetch } from "./plex-api";
import { fetchJson, PlexApiError } from "./plex-library/base";
import { queryClient } from "./query-client";
import type { PlexMediaItem, PlexTag } from "../types/library";

export type EditableType = "movie" | "show" | "season" | "episode";

const TYPE_IDS: Record<EditableType, number> = { movie: 1, show: 2, season: 3, episode: 4 };

export function isEditableType(type: string): type is EditableType {
  return Object.hasOwn(TYPE_IDS, type);
}

// ── What can be edited ──

export interface FieldDef {
  /** Name in both the item JSON and the edit request. */
  name: string;
  label: string;
  kind: "text" | "multiline" | "date" | "rating";
  types: readonly EditableType[];
  required?: boolean;
}

const ALL: readonly EditableType[] = ["movie", "show", "season", "episode"];
const TOP: readonly EditableType[] = ["movie", "show"];
const NOT_SEASON: readonly EditableType[] = ["movie", "show", "episode"];

const FIELDS: readonly FieldDef[] = [
  { name: "title", label: "Title", kind: "text", types: ALL, required: true },
  { name: "titleSort", label: "Sort Title", kind: "text", types: NOT_SEASON },
  { name: "originalTitle", label: "Original Title", kind: "text", types: TOP },
  { name: "editionTitle", label: "Edition", kind: "text", types: ["movie"] },
  { name: "originallyAvailableAt", label: "Originally Available", kind: "date", types: NOT_SEASON },
  { name: "contentRating", label: "Content Rating", kind: "text", types: NOT_SEASON },
  { name: "rating", label: "Critic Rating", kind: "rating", types: ALL },
  { name: "audienceRating", label: "Audience Rating", kind: "rating", types: ALL },
  { name: "studio", label: "Studio", kind: "text", types: TOP },
  { name: "tagline", label: "Tagline", kind: "text", types: TOP },
  { name: "summary", label: "Summary", kind: "multiline", types: ALL },
];

export interface TagDef {
  /** Name in the edit request and in the item's lock list. */
  name: string;
  /** Array property in the item JSON. */
  source: string;
  label: string;
  tab: "tags" | "labels";
  types: readonly EditableType[];
}

const TAGS: readonly TagDef[] = [
  { name: "genre", source: "Genre", label: "Genres", tab: "tags", types: TOP },
  { name: "collection", source: "Collection", label: "Collections", tab: "tags", types: ALL },
  { name: "director", source: "Director", label: "Directors", tab: "tags", types: ["movie", "episode"] },
  { name: "writer", source: "Writer", label: "Writers", tab: "tags", types: ["movie", "episode"] },
  { name: "producer", source: "Producer", label: "Producers", tab: "tags", types: ["movie"] },
  { name: "country", source: "Country", label: "Countries", tab: "tags", types: ["movie"] },
  { name: "label", source: "Label", label: "Labels", tab: "labels", types: ALL },
];

export type ArtworkKind = "poster" | "background" | "logo" | "squareArt";

interface ArtworkPaths {
  list: string;
  select: string;
  lock: string;
}

const ARTWORK: Record<ArtworkKind, ArtworkPaths> = {
  poster: { list: "posters", select: "poster", lock: "thumb" },
  background: { list: "arts", select: "art", lock: "art" },
  logo: { list: "clearLogos", select: "clearLogo", lock: "clearLogo" },
  squareArt: { list: "squareArts", select: "squareArt", lock: "squareArt" },
};

export const fieldsFor = (type: EditableType) => FIELDS.filter((f) => f.types.includes(type));
export const tagsFor = (type: EditableType) => TAGS.filter((t) => t.types.includes(type));

// ── Loading ──

export interface ItemSetting {
  id: string;
  label: string;
  summary?: string;
  value: string;
  options: { value: string; label: string }[];
}

export interface EditableItem {
  item: PlexMediaItem;
  type: EditableType;
  sectionId: string;
  fields: Record<string, string>;
  tags: Record<string, string[]>;
  locked: ReadonlySet<string>;
  settings: ItemSetting[];
}

interface RawSetting {
  id: string;
  label?: string;
  summary?: string;
  value?: unknown;
  default?: unknown;
  hidden?: boolean;
  enumValues?: string;
}

type RawItem = PlexMediaItem & {
  librarySectionID?: number | string;
  Field?: { name: string; locked?: boolean | number | string }[];
  Preferences?: { Setting?: RawSetting[] };
};

const isTrue = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";

/** Plex sends choices as "value:Label|value:Label", or plain "a|b". */
export function parseEnumValues(raw: string): { value: string; label: string }[] {
  return raw.split("|").filter(Boolean).map((entry) => {
    const at = entry.indexOf(":");
    return at < 0
      ? { value: entry, label: entry }
      : { value: entry.slice(0, at), label: entry.slice(at + 1) };
  });
}

export async function getEditableItem(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  signal?: AbortSignal,
): Promise<EditableItem> {
  const data = await fetchJson<{
    MediaContainer: { librarySectionID?: number | string; Metadata?: RawItem[] };
  }>(
    serverUri,
    serverToken,
    `/library/metadata/${encodeURIComponent(ratingKey)}?includePreferences=1&includeGuids=1`,
    signal,
  );
  const item = data.MediaContainer.Metadata?.[0];
  if (!item) throw new Error(`No metadata found for ratingKey ${ratingKey}`);
  if (!isEditableType(item.type)) throw new Error(`Editing a ${item.type} is not supported`);
  const sectionId = String(item.librarySectionID ?? data.MediaContainer.librarySectionID ?? "");
  if (!sectionId) throw new Error("Cannot determine the item's library section");

  const raw = item as unknown as Record<string, unknown>;
  const fields: Record<string, string> = {};
  for (const f of fieldsFor(item.type)) fields[f.name] = raw[f.name] == null ? "" : String(raw[f.name]);
  const tags: Record<string, string[]> = {};
  for (const t of tagsFor(item.type)) {
    tags[t.name] = ((raw[t.source] as PlexTag[] | undefined) ?? []).map((x) => x.tag);
  }

  return {
    item,
    type: item.type,
    sectionId,
    fields,
    tags,
    locked: new Set((item.Field ?? []).filter((f) => isTrue(f.locked)).map((f) => f.name)),
    settings: (item.Preferences?.Setting ?? [])
      .filter((s) => s.enumValues && !s.hidden)
      .map((s) => ({
        id: s.id,
        label: s.label || s.id,
        summary: s.summary,
        value: String(s.value ?? s.default ?? ""),
        options: parseEnumValues(s.enumValues!),
      })),
  };
}

// ── Fields, tags and locks ──

export interface MetadataDraft {
  fields: Record<string, string>;
  tags: Record<string, string[]>;
  locked: ReadonlySet<string>;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Query parameters for what differs between `original` and `draft`; empty
 * when nothing does. Unchanged fields are never sent, so an edit cannot
 * overwrite or lock something the user did not touch.
 */
export function buildEditParams(original: EditableItem, draft: MetadataDraft): URLSearchParams {
  const params = new URLSearchParams();
  const lock = (name: string) => params.set(`${name}.locked`, draft.locked.has(name) ? "1" : "0");

  for (const { name } of fieldsFor(original.type)) {
    const value = draft.fields[name] ?? "";
    if (value !== original.fields[name]) {
      params.set(`${name}.value`, value);
      lock(name);
    }
  }

  for (const { name } of tagsFor(original.type)) {
    const before = original.tags[name] ?? [];
    const after = draft.tags[name] ?? [];
    if (sameList(before, after)) continue;
    // The whole final list goes by index, and dropped tags are named in the
    // "-" parameter: Plex merges indexed tags rather than replacing the set.
    after.forEach((tag, i) => params.set(`${name}[${i}].tag.tag`, tag));
    const removed = before.filter((tag) => !after.includes(tag));
    if (removed.length > 0) {
      // Each tag is encoded before joining so a comma inside one survives.
      params.set(`${name}[].tag.tag-`, removed.map(encodeURIComponent).join(","));
    }
    lock(name);
  }

  for (const name of new Set([...original.locked, ...draft.locked])) {
    if (original.locked.has(name) !== draft.locked.has(name)) lock(name);
  }
  return params;
}

async function send(
  serverUri: string,
  serverToken: string,
  method: "PUT" | "POST",
  path: string,
  body?: ArrayBuffer,
): Promise<void> {
  const headers = await getServerHeaders(serverToken);
  const response = await timedFetch(`${serverUri}${path}`, {
    method,
    headers,
    body,
    // Plex downloads or stores the image before it answers.
    ...(method === "POST" ? { timeoutMs: 60_000 } : {}),
  });
  if (!response.ok) throw new PlexApiError(response.status, response.statusText);
}

export async function saveMetadataEdits(
  serverUri: string,
  serverToken: string,
  original: EditableItem,
  edits: URLSearchParams,
): Promise<void> {
  const params = new URLSearchParams({
    type: String(TYPE_IDS[original.type]),
    id: original.item.ratingKey,
  });
  edits.forEach((value, key) => params.append(key, value));
  // Names only: values are the user's own library text.
  logger.info("metadata-edit", "saving edits", {
    ratingKey: original.item.ratingKey,
    fields: [...edits.keys()],
  });
  await send(
    serverUri,
    serverToken,
    "PUT",
    `/library/sections/${encodeURIComponent(original.sectionId)}/all?${params}`,
  );
}

export async function saveItemSettings(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  values: Record<string, string>,
): Promise<void> {
  await send(
    serverUri,
    serverToken,
    "PUT",
    `/library/metadata/${encodeURIComponent(ratingKey)}/prefs?${new URLSearchParams(values)}`,
  );
}

// ── Artwork ──

export interface ArtworkOption {
  /** Identifies the image to Plex when selecting it. */
  id: string;
  /** Path or URL to show, for the server's photo transcoder. */
  image: string;
  selected: boolean;
  provider?: string;
}

/** A choice made in the dialog, applied only on save. */
export type ArtworkChoice =
  | { source: "existing"; id: string }
  | { source: "url"; url: string }
  | { source: "file"; file: Blob; name: string };

/** Name of the lock that stops a metadata refresh replacing this artwork. */
export const artworkLockName = (kind: ArtworkKind) => ARTWORK[kind].lock;

const artworkPath = (ratingKey: string, leaf: string) =>
  `/library/metadata/${encodeURIComponent(ratingKey)}/${leaf}`;

export async function getArtworkOptions(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  kind: ArtworkKind,
  signal?: AbortSignal,
): Promise<ArtworkOption[]> {
  const data = await fetchJson<{
    MediaContainer: {
      Metadata?: { key?: string; ratingKey?: string; thumb?: string; selected?: unknown; provider?: string }[];
    };
  }>(serverUri, serverToken, artworkPath(ratingKey, ARTWORK[kind].list), signal);
  return (data.MediaContainer.Metadata ?? [])
    .filter((o) => o.ratingKey)
    .map((o) => ({
      id: o.ratingKey!,
      image: o.thumb || o.key || "",
      selected: isTrue(o.selected),
      provider: o.provider,
    }));
}

/** Apply an artwork choice. Its lock is part of the metadata draft. */
export async function applyArtwork(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  kind: ArtworkKind,
  choice: ArtworkChoice,
): Promise<void> {
  const { list, select } = ARTWORK[kind];
  const pick = (id: string) =>
    send(serverUri, serverToken, "PUT", artworkPath(ratingKey, `${select}?${new URLSearchParams({ url: id })}`));

  if (choice.source === "existing") {
    await pick(choice.id);
  } else {
    const before = new Set(
      (await getArtworkOptions(serverUri, serverToken, ratingKey, kind)).map((o) => o.id),
    );
    if (choice.source === "url") {
      await send(serverUri, serverToken, "POST", artworkPath(ratingKey, `${list}?${new URLSearchParams({ url: choice.url })}`));
    } else {
      await send(serverUri, serverToken, "POST", artworkPath(ratingKey, list), await choice.file.arrayBuffer());
    }
    // Plex normally selects an upload itself; make sure of it.
    const added = (await getArtworkOptions(serverUri, serverToken, ratingKey, kind))
      .find((o) => !before.has(o.id));
    if (added && !added.selected) await pick(added.id);
  }
}

// ── After a save ──

const EDIT_AFFECTED_CACHES = [
  "item-detail:", "dashboard:", "library:", "collections:", "season-cast:", "actor-media:",
];

/**
 * Drop everything that may still show the old title or artwork. Broad on
 * purpose: an edit is rare, and a show's title and poster are repeated in its
 * seasons, episodes, shelves and collections.
 */
export function invalidateAfterMetadataEdit(): void {
  cacheInvalidateWhere((key) => EDIT_AFFECTED_CACHES.some((prefix) => key.startsWith(prefix)));
  void queryClient.invalidateQueries();
}

export function metadataEditErrorMessage(err: unknown): string {
  if (err instanceof PlexApiError && (err.status === 401 || err.status === 403)) {
    return "Plex refused the change. Only the server's owner can edit metadata.";
  }
  if (err instanceof PlexApiError) return `Plex could not save the change (error ${err.status}).`;
  return "Could not reach the Plex server. Check the connection and try again.";
}
