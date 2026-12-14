import {
  saveServer, getRelaySelection, getRelayUrl, recordRelaySuggestion, removeRelaySuggestion,
  restoreRelaySuggestion, saveRelayUrl, clearRelayUrl, relayTokenFor, getServerRelaySettings,
} from "../storage";

const A = { name: "bd-server", clientIdentifier: "machine-a", accessToken: "server-token-a", uri: "https://10.0.0.5:32400" };
const B = { name: "other", clientIdentifier: "machine-b", accessToken: "server-token-b", uri: "https://10.0.0.9:32400" };
const SUGGESTED = "wss://relay.example.test/ws";

describe("per-server relay settings", () => {
  beforeEach(async () => {
    localStorage.clear();
    await saveServer(A);
  });

  it("applies a server's suggestion over the derived relay, for that server only", async () => {
    expect(await recordRelaySuggestion(A.clientIdentifier, SUGGESTED)).toBe(true);
    expect(await getRelaySelection(A)).toMatchObject({ url: SUGGESTED, source: "suggested" });
    expect(await getRelayUrl(A.uri)).toBe(SUGGESTED);
    expect(await getRelaySelection(B)).toMatchObject({ url: "ws://10.0.0.9:9847/ws", source: "automatic" });
  });

  it("a URL the user typed wins over the suggestion, and reset returns to it", async () => {
    await recordRelaySuggestion(A.clientIdentifier, SUGGESTED);
    await saveRelayUrl("wss://mine.test/ws", A.clientIdentifier);
    expect(await getRelaySelection(A)).toMatchObject({ url: "wss://mine.test/ws", source: "custom" });
    // A later advertisement of the same URL does not undo the override.
    expect(await recordRelaySuggestion(A.clientIdentifier, SUGGESTED)).toBe(false);
    expect((await getRelaySelection(A)).source).toBe("custom");
    // A changed advertisement while overridden is recorded but not applied.
    expect(await recordRelaySuggestion(A.clientIdentifier, "wss://relay2.example.test/ws")).toBe(false);
    expect((await getRelaySelection(A)).url).toBe("wss://mine.test/ws");
    await clearRelayUrl(A.clientIdentifier);
    expect(await getRelaySelection(A)).toMatchObject({ url: "wss://relay2.example.test/ws", source: "suggested" });
  });

  it("a removed suggestion stays removed until the server advertises a different URL", async () => {
    await recordRelaySuggestion(A.clientIdentifier, SUGGESTED);
    await removeRelaySuggestion(A.clientIdentifier);
    // Next launch re-reads the same advertisement: still removed.
    expect(await recordRelaySuggestion(A.clientIdentifier, SUGGESTED)).toBe(false);
    expect(await getRelaySelection(A)).toMatchObject({ source: "automatic", suggestion: { url: SUGGESTED, removed: true } });
    await restoreRelaySuggestion(A.clientIdentifier);
    expect((await getRelaySelection(A)).source).toBe("suggested");
    await removeRelaySuggestion(A.clientIdentifier);
    // A changed advertised URL is offered again.
    expect(await recordRelaySuggestion(A.clientIdentifier, "wss://new.example.test/ws")).toBe(true);
    expect(await getRelaySelection(A)).toMatchObject({ url: "wss://new.example.test/ws", source: "suggested" });
  });

  it("an advertisement that disappears is forgotten; a typed URL is kept", async () => {
    await recordRelaySuggestion(A.clientIdentifier, SUGGESTED);
    await saveRelayUrl("wss://mine.test/ws", A.clientIdentifier);
    await recordRelaySuggestion(A.clientIdentifier, null);
    expect(await getServerRelaySettings(A.clientIdentifier)).toEqual({ manual: "wss://mine.test/ws" });
  });

  it("moves the legacy device-wide URL onto the first server that reads it", async () => {
    await saveRelayUrl("ws://legacy.test:9847/ws");
    expect(await getRelaySelection(A)).toMatchObject({ url: "ws://legacy.test:9847/ws", source: "custom" });
    expect(localStorage.getItem("prexu_relay_url")).toBeNull();
    expect((await getRelaySelection(B)).source).toBe("automatic");
  });

  it("sends a suggested relay only the server's token, never the account token", async () => {
    await recordRelaySuggestion(A.clientIdentifier, SUGGESTED);
    expect(await relayTokenFor(SUGGESTED, "account-token")).toBe("server-token-a");
    // Still true if the user typed the same address, or removed the suggestion.
    await saveRelayUrl(SUGGESTED, A.clientIdentifier);
    expect(await relayTokenFor(SUGGESTED, "account-token")).toBe("server-token-a");
    await removeRelaySuggestion(A.clientIdentifier);
    expect(await relayTokenFor(SUGGESTED, "account-token")).toBe("server-token-a");
    // Relays the server did not suggest keep today's behaviour.
    expect(await relayTokenFor("wss://mine.test/ws", "account-token")).toBe("account-token");
    expect(await relayTokenFor("ws://10.0.0.5:9847/ws", "account-token")).toBe("account-token");
    // Another server's suggestion never applies to this server's token.
    await saveServer(B);
    expect(await relayTokenFor(SUGGESTED, "account-token")).toBe("account-token");
  });
});
