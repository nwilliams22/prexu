/**
 * Server-suggested Watch Together relay.
 *
 * A Plex server owner advertises their relay to everyone they share a library
 * with by creating a collection titled "Prexu" whose summary contains the
 * relay's `wss://…/ws` address. Collections are server content: only the
 * owner (or the server's admins) can write them, and every shared user who
 * can see that library can read them.
 *
 * A suggestion is applied only when the relay itself confirms it admits this
 * server's users by their server-scoped token (`GET /server-auth`). Prexu then
 * sends that relay the server's own access token, never the plex.tv account
 * token (see `relayTokenFor`), so a hostile server owner learns nothing from a
 * user that they did not already hold. See docs/watch-together-relay-suggestion.md.
 */
import { getServerHeaders, timedFetch } from "./plex-api";
import { recordRelaySuggestion } from "./storage";
import { logger } from "./logger";
import type { ServerData } from "../types/plex";

/** Title of the advertisement collection (compared case-insensitively). */
export const RELAY_COLLECTION_TITLE = "Prexu";
const MAX_RELAY_URL_LENGTH = 256;
const MAX_SECTIONS = 30;
const DISCOVERY_TIMEOUT_MS = 8000;
/** Re-check a server's advertisement at most this often (per app run). */
const REFRESH_INTERVAL_MS = 10 * 60 * 1000;

/**
 * The first `wss://` address in `summary` that is a safe relay URL, or null.
 *
 * Guards: `wss://` only (a `ws://` address would carry the token in clear
 * text; debug builds alone also accept `ws://127.0.0.1|localhost/ws`); a DNS host name or IP address with no credentials; path `/ws`; no
 * query or fragment; at most 256 characters.
 */
export function parseAdvertisedRelay(summary: string | null | undefined): string | null {
  if (!summary || summary.length > 4096) return null;
  for (const match of summary.matchAll(/wss?:\/\/[^\s"'<>]+/gi)) {
    const candidate = match[0].replace(/[.,;:!?)\]]+$/, "");
    const url = validRelayUrl(candidate);
    if (url) return url;
  }
  return null;
}

function validRelayUrl(value: string): string | null {
  if (value.length > MAX_RELAY_URL_LENGTH) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "wss:" && !devLoopbackRelay(url)) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/ws") return null;
  const host = url.hostname;
  if (!host || host.length > 253) return null;
  const isIpv6 = host.startsWith("[") && host.endsWith("]");
  const isName = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(host);
  if (!isIpv6 && !isName) return null;
  return url.href;
}

/**
 * Debug builds only: allow a plain `ws://` relay on this machine's loopback
 * address, so the real-app QA run can use a local relay without a trusted TLS
 * certificate (decision on BAD-836). `import.meta.env.DEV` is the constant
 * `false` in release builds, so this exception is compiled out of them; no
 * runtime flag, environment variable or setting can enable it.
 */
function devLoopbackRelay(url: URL): boolean {
  if (!import.meta.env.DEV) return false;
  return url.protocol === "ws:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.pathname === "/ws";
}

interface PlexDirectory { key?: string; type?: string }
interface PlexMetadata { title?: string; summary?: string }

async function getJson<T>(server: ServerData, path: string): Promise<T | null> {
  const response = await timedFetch(`${server.uri}${path}`, {
    headers: await getServerHeaders(server.accessToken),
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    retries: 0,
  });
  if (!response.ok) return null;
  return (await response.json()) as T;
}

/** The advertised relay URL in `server`'s libraries, or null. */
export async function findAdvertisedRelay(server: ServerData): Promise<string | null> {
  const sections = await getJson<{ MediaContainer?: { Directory?: PlexDirectory[] } }>(server, "/library/sections");
  const keys = (sections?.MediaContainer?.Directory ?? [])
    .map((d) => d.key)
    .filter((k): k is string => typeof k === "string" && /^\d+$/.test(k))
    .slice(0, MAX_SECTIONS);
  for (const key of keys) {
    const found = await getJson<{ MediaContainer?: { Metadata?: PlexMetadata[] } }>(
      server,
      `/library/sections/${key}/all?type=18&title=${encodeURIComponent(RELAY_COLLECTION_TITLE)}`,
    );
    for (const item of found?.MediaContainer?.Metadata ?? []) {
      if (item.title?.trim().toLowerCase() !== RELAY_COLLECTION_TITLE.toLowerCase()) continue;
      const url = parseAdvertisedRelay(item.summary);
      if (url) return url;
    }
  }
  return null;
}

/** `wss://host/ws` → `https://host/server-auth?machine_id=…`. */
export function serverAuthProbeUrl(relayUrl: string, machineId: string): string {
  const url = new URL(relayUrl);
  url.protocol = url.protocol === "ws:" ? "http:" : "https:";
  url.pathname = "/server-auth";
  url.search = `?machine_id=${encodeURIComponent(machineId)}`;
  return url.href;
}

/**
 * Whether the relay admits `machineId`'s users by their server token. Throws
 * when the relay cannot be asked (network error, or an older relay without
 * the endpoint answering an error status).
 */
export async function relayServesServer(relayUrl: string, machineId: string): Promise<boolean> {
  const response = await timedFetch(serverAuthProbeUrl(relayUrl, machineId), {
    headers: { Accept: "application/json" },
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    retries: 0,
  });
  if (!response.ok) throw new Error(`relay probe HTTP ${response.status}`);
  const body = (await response.json()) as { server_token_auth?: unknown };
  return body.server_token_auth === true;
}

const lastChecked = new Map<string, number>();

/** Forget per-run throttling (tests). */
export function resetRelaySuggestionThrottle(): void { lastChecked.clear(); }

/**
 * Read `server`'s advertisement and record it. Returns true when a new
 * suggestion was applied (the caller shows a small notice). Network failures
 * leave the stored setting unchanged.
 */
export async function refreshRelaySuggestion(server: ServerData, force = false): Promise<boolean> {
  const id = server.clientIdentifier;
  const now = Date.now();
  if (!force && now - (lastChecked.get(id) ?? -Infinity) < REFRESH_INTERVAL_MS) return false;
  lastChecked.set(id, now);
  let advertised: string | null;
  try {
    advertised = await findAdvertisedRelay(server);
  } catch {
    void logger.warn("watch:relay", "could not read the server's relay suggestion");
    return false;
  }
  if (advertised) {
    let serves: boolean;
    try {
      serves = await relayServesServer(advertised, id);
    } catch {
      // Unreachable right now: keep whatever is stored (including "removed").
      void logger.info("watch:relay", "server-suggested relay not reachable; setting unchanged", { relay: new URL(advertised).origin });
      return false;
    }
    if (!serves) {
      // The relay says it does not take this server's token: never apply it.
      void logger.info("watch:relay", "server-suggested relay ignored: it does not accept this server's token", { relay: new URL(advertised).origin });
      advertised = null;
    }
  }
  const applied = await recordRelaySuggestion(id, advertised);
  if (applied && advertised) {
    void logger.info("watch:relay", "server-suggested relay applied", { relay: new URL(advertised).origin });
  }
  return applied;
}
