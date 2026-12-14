import { parseAdvertisedRelay, refreshRelaySuggestion, resetRelaySuggestionThrottle, serverAuthProbeUrl } from "./relay-suggestion";
import { getRelaySelection, removeRelaySuggestion, saveServer } from "./storage";

const SERVER = { name: "bd-server", clientIdentifier: "0f1e2d3c4b5a6978", accessToken: "server-token", uri: "https://plex.test:32400" };

describe("parseAdvertisedRelay", () => {
  it("accepts a wss:// relay address inside free text", () => {
    expect(parseAdvertisedRelay("Prexu Watch Together relay: wss://relay.example.test/ws.")).toBe("wss://relay.example.test/ws");
    expect(parseAdvertisedRelay("wss://relay.example.test:8443/ws")).toBe("wss://relay.example.test:8443/ws");
  });
  it.each([
    ["plain ws://", "ws://relay.example.test/ws"],
    ["plain ws:// on the LAN", "ws://192.168.1.5:9847/ws"],
    ["http", "https://relay.example.test/ws"],
    ["credentials", "wss://user:pw@relay.example.test/ws"],
    ["query", "wss://relay.example.test/ws?token=x"],
    ["fragment", "wss://relay.example.test/ws#x"],
    ["other path", "wss://relay.example.test/other"],
    ["bad host", "wss://bad_host!/ws"],
    ["too long", `wss://${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.test/ws`],
    ["empty", ""],
  ])("rejects %s", (_label, text) => {
    expect(parseAdvertisedRelay(text)).toBeNull();
  });
  it("debug builds accept a loopback ws:// relay and nothing else plain", () => {
    expect(import.meta.env.DEV).toBe(true);
    expect(parseAdvertisedRelay("ws://127.0.0.1:9847/ws")).toBe("ws://127.0.0.1:9847/ws");
    expect(parseAdvertisedRelay("ws://localhost:9847/ws")).toBe("ws://localhost:9847/ws");
    for (const text of ["ws://192.168.1.5:9847/ws", "ws://relay.example.test/ws", "ws://127.0.0.1:9847/other", "ws://127.0.0.2/ws"]) {
      expect(parseAdvertisedRelay(text)).toBeNull();
    }
    expect(serverAuthProbeUrl("ws://127.0.0.1:9847/ws", "abc")).toBe("http://127.0.0.1:9847/server-auth?machine_id=abc");
  });
  it("release builds accept no ws:// relay at all, loopback included", () => {
    vi.stubEnv("DEV", false);
    try {
      expect(parseAdvertisedRelay("ws://127.0.0.1:9847/ws")).toBeNull();
      expect(parseAdvertisedRelay("ws://localhost:9847/ws")).toBeNull();
      expect(parseAdvertisedRelay("wss://relay.example.test/ws")).toBe("wss://relay.example.test/ws");
    } finally { vi.unstubAllEnvs(); }
  });
  it("builds the probe URL from the relay host", () => {
    expect(serverAuthProbeUrl("wss://relay.example.test/ws", "abc-123")).toBe("https://relay.example.test/server-auth?machine_id=abc-123");
  });
});

describe("refreshRelaySuggestion", () => {
  let relayAnswer: () => Response;
  let summary: string;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/library/sections")) return Response.json({ MediaContainer: { Directory: [{ key: "1" }, { key: "2" }] } });
    if (url.includes("/library/sections/2/all")) return Response.json({ MediaContainer: { Metadata: [{ title: "Prexu", summary }] } });
    if (url.includes("/library/sections/1/all")) return Response.json({ MediaContainer: { Metadata: [{ title: "Prexu Picks", summary: "wss://wrong.example.test/ws" }] } });
    if (url.startsWith("https://relay.example.test/server-auth")) return relayAnswer();
    throw new Error(`unexpected ${url}`);
  });

  beforeEach(async () => {
    localStorage.clear();
    resetRelaySuggestionThrottle();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockClear();
    summary = "Watch Together relay: wss://relay.example.test/ws";
    relayAnswer = () => Response.json({ server_token_auth: true });
    await saveServer(SERVER);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("applies a relay that confirms it serves this server", async () => {
    expect(await refreshRelaySuggestion(SERVER)).toBe(true);
    expect(await getRelaySelection(SERVER)).toMatchObject({ url: "wss://relay.example.test/ws", source: "suggested" });
    const probe = fetchMock.mock.calls.map(([u]) => String(u)).find((u) => u.includes("/server-auth"));
    expect(probe).toBe("https://relay.example.test/server-auth?machine_id=0f1e2d3c4b5a6978");
    // The server is read with its own token; the relay probe carries none.
    for (const [u, init] of fetchMock.mock.calls) {
      const token = new Headers((init as RequestInit | undefined)?.headers).get("X-Plex-Token");
      expect(token).toBe(String(u).startsWith(SERVER.uri) ? "server-token" : null);
    }
  });

  it("ignores a relay whose owner does not match (it refuses this server's token)", async () => {
    relayAnswer = () => Response.json({ server_token_auth: false });
    expect(await refreshRelaySuggestion(SERVER)).toBe(false);
    expect((await getRelaySelection(SERVER)).source).toBe("automatic");
  });

  it("ignores a ws:// advertisement without asking the relay", async () => {
    summary = "ws://relay.example.test/ws";
    expect(await refreshRelaySuggestion(SERVER)).toBe(false);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("server-auth"))).toBe(false);
    expect((await getRelaySelection(SERVER)).source).toBe("automatic");
  });

  it("keeps a removed suggestion removed, including when the relay is unreachable", async () => {
    await refreshRelaySuggestion(SERVER);
    await removeRelaySuggestion(SERVER.clientIdentifier);
    expect(await refreshRelaySuggestion(SERVER, true)).toBe(false);
    relayAnswer = () => { throw new TypeError("network"); };
    expect(await refreshRelaySuggestion(SERVER, true)).toBe(false);
    expect(await getRelaySelection(SERVER)).toMatchObject({ source: "automatic", suggestion: { removed: true } });
  });

  it("checks a server at most once per interval unless forced", async () => {
    await refreshRelaySuggestion(SERVER);
    const calls = fetchMock.mock.calls.length;
    await refreshRelaySuggestion(SERVER);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
});
