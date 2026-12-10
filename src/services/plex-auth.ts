/**
 * Plex OAuth authentication using the PIN-based flow.
 *
 * Flow:
 * 1. POST /api/v2/pins to create a PIN
 * 2. Open browser to app.plex.tv/auth with the PIN code
 * 3. Poll GET /api/v2/pins/{id} until authToken is returned
 */

import type { PlexPin } from "../types/plex";
import { getClientIdentifier } from "./storage";
import { timedFetch } from "./plex-api";

const PLEX_API_BASE = "https://clients.plex.tv/api/v2";
const APP_NAME = "Prexu";
// The user usually approves the PIN within seconds of the browser opening, so
// poll quickly at first: a 2 s interval alone left up to 2 s between approval
// and sign-in (BAD-637: 2.7-3.1 s PIN-link-to-home on an RTX 5090, of which
// rendering was only ~0.25 s). Back off after the fast window to keep a
// long-open browser tab from polling plex.tv at 2 Hz for five minutes.
export const FAST_POLL_INTERVAL_MS = 500;
export const FAST_POLL_WINDOW_MS = 30000;
export const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 300000; // 5 minutes

/** Build the common Plex headers required for all API calls */
async function getPlexHeaders(): Promise<Record<string, string>> {
  const clientId = await getClientIdentifier();
  return {
    Accept: "application/json",
    "X-Plex-Product": APP_NAME,
    "X-Plex-Version": "0.1.0",
    "X-Plex-Client-Identifier": clientId,
    "X-Plex-Platform": "Web",
  };
}

/** Create a new PIN for authentication */
export async function createPin(signal?: AbortSignal): Promise<PlexPin> {
  const headers = await getPlexHeaders();

  const response = await timedFetch(`${PLEX_API_BASE}/pins`, {
    method: "POST",
    signal,
    headers: {
      ...headers,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "strong=true",
  });

  if (!response.ok) {
    throw new Error(`Failed to create PIN: ${response.status} ${response.statusText}`);
  }

  return response.json() as Promise<PlexPin>;
}

/** Get the Plex auth URL to open in the browser */
export async function getAuthUrl(pinCode: string): Promise<string> {
  const clientId = await getClientIdentifier();
  const params = new URLSearchParams({
    clientID: clientId,
    code: pinCode,
    "context[device][product]": APP_NAME,
  });
  return `https://app.plex.tv/auth#?${params.toString()}`;
}

/**
 * Whether a PIN is past its lifetime.
 *
 * `createdAt` and `expiresAt` are both plex.tv server times, so their gap is the
 * PIN lifetime whatever this machine's clock says. Comparing `expiresAt` with the
 * local wall clock fails on the first poll when the local clock is ahead of
 * plex.tv by more than the lifetime (for example a Windows machine that reads a
 * UTC hardware clock as local time), so the lifetime is measured from when
 * polling began instead.
 */
export function pinExpired(
  pin: Pick<PlexPin, "createdAt" | "expiresAt">,
  elapsedMs: number,
): boolean {
  const expires = Date.parse(pin.expiresAt);
  const created = pin.createdAt ? Date.parse(pin.createdAt) : Number.NaN;
  if (Number.isFinite(expires) && Number.isFinite(created)) {
    return elapsedMs >= expires - created;
  }
  // No server creation time: fall back to the local wall clock.
  return Number.isFinite(expires) && expires < Date.now();
}

/** Poll a PIN until the user authenticates or the PIN expires */
export async function pollForAuth(pinId: number, signal?: AbortSignal): Promise<string> {
  const headers = await getPlexHeaders();
  signal?.throwIfAborted();
  const startTime = Date.now();

  while (Date.now() - startTime < POLL_TIMEOUT_MS) {
    // Use a cache-busting param to bypass request deduplication —
    // each poll must be a fresh request to check for updated authToken.
    const response = await timedFetch(
      `${PLEX_API_BASE}/pins/${pinId}?_t=${Date.now()}`,
      { headers, signal },
    );

    if (!response.ok) {
      throw new Error(`Failed to check PIN: ${response.status}`);
    }

    const pin = (await response.json()) as PlexPin;

    signal?.throwIfAborted();

    if (pin.authToken) {
      return pin.authToken;
    }

    if (pinExpired(pin, Date.now() - startTime)) {
      throw new Error("Authentication timed out. The PIN has expired.");
    }

    // Wait before polling again
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, Date.now() - startTime < FAST_POLL_WINDOW_MS ? FAST_POLL_INTERVAL_MS : POLL_INTERVAL_MS);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    signal?.throwIfAborted();
  }

  throw new Error("Authentication timed out. Please try again.");
}
