/**
 * Server and relay URL storage.
 */

import type { ServerData } from "../../types/plex";
import { STORAGE_KEYS, storageFor, localStore } from "./backends";

const DEFAULT_RELAY_PORT = 9847;

// ── Server data ──

/** Save selected server */
export async function saveServer(data: ServerData): Promise<void> {
  await storageFor(STORAGE_KEYS.SERVER).set(STORAGE_KEYS.SERVER, data);
}

/** Get stored selected server */
export async function getServer(): Promise<ServerData | null> {
  return storageFor(STORAGE_KEYS.SERVER).get<ServerData>(STORAGE_KEYS.SERVER);
}

/** Clear selected server (to re-pick) */
export async function clearServer(): Promise<void> {
  await storageFor(STORAGE_KEYS.SERVER).remove(STORAGE_KEYS.SERVER);
}

// ── Relay Server URL ──

/**
 * Derive the relay URL from a Plex server URI.
 * Since the relay runs on the same machine as Plex, we extract the hostname
 * from the Plex server address and use the default relay port.
 * This means friends don't need to configure anything — it "just works".
 */
export function deriveRelayUrl(serverUri: string): string {
  try {
    const url = new URL(serverUri);
    let host = url.hostname;

    // .plex.direct hostnames encode the IP as e.g. "192-168-1-50.abc123.plex.direct"
    // Extract the actual IP so the relay is reachable without DNS
    if (host.endsWith(".plex.direct")) {
      const ipPart = host.split(".")[0] ?? "";
      const ip = ipPart.replace(/-/g, ".");
      // Validate it looks like an IP (4 octets)
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
        host = ip;
      }
    }

    return `ws://${host}:${DEFAULT_RELAY_PORT}/ws`;
  } catch {
    return `ws://localhost:${DEFAULT_RELAY_PORT}/ws`;
  }
}

// ── Per-server relay settings ──
//
// Relay settings belong to a Plex server (keyed by its machineIdentifier), so
// one server owner's relay never affects another server. Priority:
//   a URL the user typed for this server
//   > the legacy device-wide URL (migrated onto the first server that reads it)
//   > a relay this server advertises (unless the user removed it)
//   > the relay derived from the server address.

/** A relay a Plex server advertised to its users (see relay-suggestion.ts). */
export interface RelaySuggestion {
  url: string;
  /** The user removed it; stays removed until the server advertises another URL. */
  removed: boolean;
}

export interface ServerRelaySettings {
  /** A URL the user typed for this server. */
  manual?: string;
  suggestion?: RelaySuggestion;
}

export type RelaySource = "custom" | "suggested" | "automatic";

export interface RelaySelection {
  url: string;
  source: RelaySource;
  /** The server's advertisement, applied or removed. */
  suggestion: RelaySuggestion | null;
}

type RelaySettingsMap = Record<string, ServerRelaySettings>;

async function readRelayMap(strict: boolean): Promise<RelaySettingsMap> {
  const map = await (strict ? localStore.getStrict<RelaySettingsMap> : localStore.get<RelaySettingsMap>)(STORAGE_KEYS.RELAY_SERVERS);
  return map && typeof map === "object" ? map : {};
}

async function updateServerRelay(
  machineId: string,
  change: (current: ServerRelaySettings) => ServerRelaySettings,
): Promise<ServerRelaySettings> {
  const map = await readRelayMap(true);
  const next = change({ ...map[machineId] });
  if (!next.manual && !next.suggestion) delete map[machineId];
  else map[machineId] = next;
  await localStore.set(STORAGE_KEYS.RELAY_SERVERS, map);
  return next;
}

/**
 * This server's relay settings. A legacy device-wide URL is moved onto the
 * first server that reads it, so it keeps working for the server it was
 * typed for and stops overriding every other server.
 */
export async function getServerRelaySettings(machineId: string, strict = false): Promise<ServerRelaySettings> {
  const map = await readRelayMap(strict);
  const legacy = await (strict ? localStore.getStrict<string> : localStore.get<string>)(STORAGE_KEYS.RELAY_URL);
  if (!legacy) return { ...map[machineId] };
  const migrated = await updateServerRelay(machineId, (current) => ({ ...current, manual: current.manual ?? legacy }));
  await localStore.remove(STORAGE_KEYS.RELAY_URL);
  return migrated;
}

/** True when two relay URLs name the same endpoint. */
export function sameRelayUrl(a: string, b: string): boolean {
  try { return new URL(a).href === new URL(b).href; } catch { return false; }
}

/**
 * Resolve the relay for `server` (`null` when no server is selected).
 */
export async function getRelaySelection(
  server: { clientIdentifier: string; uri: string } | null,
  strict = false,
): Promise<RelaySelection> {
  if (!server) {
    const legacy = await (strict ? localStore.getStrict<string> : localStore.get<string>)(STORAGE_KEYS.RELAY_URL);
    if (legacy) return { url: legacy, source: "custom", suggestion: null };
    return { url: `ws://localhost:${DEFAULT_RELAY_PORT}/ws`, source: "automatic", suggestion: null };
  }
  const settings = await getServerRelaySettings(server.clientIdentifier, strict);
  const suggestion = settings.suggestion ?? null;
  if (settings.manual) return { url: settings.manual, source: "custom", suggestion };
  if (suggestion && !suggestion.removed) return { url: suggestion.url, source: "suggested", suggestion };
  return { url: deriveRelayUrl(server.uri), source: "automatic", suggestion };
}

/**
 * Record what the server advertises now (`null`: nothing). The same URL keeps
 * its removed/applied state; a different URL is offered again. Returns true
 * when a new suggestion was applied, so the caller can tell the user.
 */
export async function recordRelaySuggestion(machineId: string, advertised: string | null): Promise<boolean> {
  let applied = false;
  await updateServerRelay(machineId, (current) => {
    if (!advertised) return { manual: current.manual };
    if (current.suggestion && sameRelayUrl(current.suggestion.url, advertised)) return current;
    applied = !current.manual;
    return { ...current, suggestion: { url: advertised, removed: false } };
  });
  return applied;
}

/** Stop using this server's suggested relay; it stays removed. */
export async function removeRelaySuggestion(machineId: string): Promise<void> {
  await updateServerRelay(machineId, (current) => current.suggestion
    ? { ...current, suggestion: { ...current.suggestion, removed: true } }
    : current);
}

/** Use this server's suggested relay again after removing it. */
export async function restoreRelaySuggestion(machineId: string): Promise<void> {
  await updateServerRelay(machineId, (current) => current.suggestion
    ? { ...current, suggestion: { ...current.suggestion, removed: false } }
    : current);
}

/**
 * Which token to send to `relayUrl`. A relay the selected server advertised
 * receives only that server's own access token — never the plex.tv account
 * token — whatever the user later does with the setting. Any other relay
 * (typed by the user, or derived from the server address) receives the
 * account token as before.
 */
export async function relayTokenFor(relayUrl: string, accountToken: string): Promise<string> {
  const server = await getServer();
  if (!server) return accountToken;
  const { suggestion } = await getServerRelaySettings(server.clientIdentifier);
  return suggestion && sameRelayUrl(suggestion.url, relayUrl) ? server.accessToken : accountToken;
}

/**
 * Get the relay URL to use for the selected server (or for `serverUri` when
 * it is not the selected server's address).
 */
export async function getRelayUrl(serverUri?: string | null, strict = false): Promise<string> {
  const server = await getServer();
  if (server && (!serverUri || server.uri === serverUri)) {
    return (await getRelaySelection(server, strict)).url;
  }
  const legacy = await (strict ? localStore.getStrict<string> : localStore.get<string>)(STORAGE_KEYS.RELAY_URL);
  if (legacy) return legacy;
  if (serverUri) return deriveRelayUrl(serverUri);
  return `ws://localhost:${DEFAULT_RELAY_PORT}/ws`;
}

/** Save a relay URL the user typed, for `machineId` (or device-wide without one). */
export async function saveRelayUrl(url: string, machineId?: string): Promise<void> {
  if (machineId) await updateServerRelay(machineId, (current) => ({ ...current, manual: url }));
  else await localStore.set(STORAGE_KEYS.RELAY_URL, url);
}

/** Clear the typed relay URL (revert to the suggestion or auto-discovery). */
export async function clearRelayUrl(machineId?: string): Promise<void> {
  if (machineId) {
    await getServerRelaySettings(machineId, true);
    await updateServerRelay(machineId, (current) => ({ suggestion: current.suggestion }));
  } else {
    await localStore.remove(STORAGE_KEYS.RELAY_URL);
  }
}

/** Check if the user typed a relay URL (for `machineId`, or device-wide). */
export async function hasManualRelayUrl(strict = false, machineId?: string): Promise<boolean> {
  if (machineId) return Boolean((await getServerRelaySettings(machineId, strict)).manual);
  const url = await (strict ? localStore.getStrict<string> : localStore.get<string>)(STORAGE_KEYS.RELAY_URL);
  return url !== null;
}

/**
 * Get the relay server's HTTP base URL (for REST endpoints like TMDb proxy).
 * Converts ws://host:port/ws → http://host:port
 * Converts wss://host:port/ws → https://host:port
 */
export async function getRelayHttpUrl(serverUri?: string | null): Promise<string> {
  const wsUrl = await getRelayUrl(serverUri);
  return wsUrl
    .replace(/^wss:/, "https:")
    .replace(/^ws:/, "http:")
    .replace(/\/ws$/, "");
}
