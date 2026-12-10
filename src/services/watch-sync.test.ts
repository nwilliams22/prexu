/**
 * Tests for WatchSyncService (watch-sync.ts).
 * Uses a MockWebSocket to simulate WebSocket behavior.
 */

// Module marker for top-level await
export {};

// ── Mock WebSocket ──

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readyState = MockWebSocket.CONNECTING;
  url: string;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  sentMessages: string[] = [];

  constructor(url: string) {
    this.url = url;
    // Auto-connect in next microtask by default
    queueMicrotask(() => this.simulateOpen());
  }

  send(data: string): void {
    this.sentMessages.push(data);
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
    if (this.onclose) {
      this.onclose(new CloseEvent("close"));
    }
  }

  // Test helpers
  simulateOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    if (this.onopen) {
      this.onopen(new Event("open"));
    }
  }

  simulateMessage(data: Record<string, unknown>): void {
    if (this.onmessage) {
      this.onmessage(new MessageEvent("message", { data: JSON.stringify(data) }));
    }
  }

  simulateClose(): void {
    this.readyState = MockWebSocket.CLOSED;
    if (this.onclose) {
      this.onclose(new CloseEvent("close"));
    }
  }

  simulateError(): void {
    if (this.onerror) {
      this.onerror(new Event("error"));
    }
  }
}

// Store reference to created MockWebSocket instances
let mockWsInstance: MockWebSocket | null = null;
const mockSockets: MockWebSocket[] = [];

vi.stubGlobal("WebSocket", class extends MockWebSocket {
  constructor(url: string) {
    super(url);
    mockWsInstance = this;
    mockSockets.push(this);
  }
});

// Need to re-import after stubbing WebSocket since module might cache it
// Import the module fresh to get our mocked WebSocket
const { watchSync } = await import("./watch-sync");

describe("WatchSyncService", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockWsInstance = null;
    mockSockets.length = 0;
    watchSync.disconnect(); // clean state
  });

  afterEach(() => {
    watchSync.disconnect();
    vi.useRealTimers();
  });

  // ── connect ──

  describe("connect", () => {
    it("keeps the open socket alive while authentication is in flight", async () => {
      const disconnected = vi.fn();
      const unsub = watchSync.on("disconnected", disconnected);
      watchSync.connect("ws://localhost:9847/ws", "token", "tester", "");
      await vi.advanceTimersByTimeAsync(0);
      const socket = mockWsInstance!;

      watchSync.connect("ws://localhost:9847/ws", "token", "tester", "");
      expect(mockWsInstance).toBe(socket);
      expect(socket.readyState).toBe(MockWebSocket.OPEN);
      socket.simulateMessage({ type: "auth_ok" });
      expect(watchSync.isConnected).toBe(true);
      expect(disconnected).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(31000);
      expect(mockSockets).toHaveLength(1);
      expect(socket.sentMessages.some((message) => JSON.parse(message).type === "ping")).toBe(true);
      unsub();
    });

    it("uses the latest auth payload while a socket is still connecting", async () => {
      watchSync.connect("ws://localhost:9847/ws", "old-token", "old-user", "");
      const socket = mockWsInstance!;
      watchSync.connect("ws://localhost:9847/ws", "new-token", "new-user", "");
      await vi.advanceTimersByTimeAsync(0);
      expect(mockSockets).toHaveLength(1);
      expect(socket.readyState).toBe(MockWebSocket.OPEN);
      expect(JSON.parse(socket.sentMessages[0]).plex_token).toBe("new-token");
    });

    it("ignores callbacks from a replaced socket", async () => {
      const disconnected = vi.fn();
      const unsub = watchSync.on("disconnected", disconnected);
      watchSync.connect("ws://first.test/ws", "token", "tester", "");
      await vi.advanceTimersByTimeAsync(0);
      const old = mockWsInstance!;
      const staleClose = old.onclose;
      watchSync.connect("ws://second.test/ws", "token", "tester", "");
      await vi.advanceTimersByTimeAsync(0);
      const current = mockWsInstance!;
      current.simulateMessage({ type: "auth_ok" });
      staleClose?.(new CloseEvent("close"));
      expect(watchSync.isConnected).toBe(true);
      expect(disconnected).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(31000);
      expect(mockSockets).toHaveLength(2);
      expect(current.sentMessages.some((message) => JSON.parse(message).type === "ping")).toBe(true);
      unsub();
    });

    it("creates a WebSocket connection", () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");

      expect(mockWsInstance).not.toBeNull();
      expect(mockWsInstance!.url).toBe("ws://localhost:9847/ws");
    });

    it("sends auth message on open", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");

      // Let microtask (auto-open) run
      await vi.advanceTimersByTimeAsync(0);

      expect(mockWsInstance!.sentMessages.length).toBeGreaterThanOrEqual(1);
      const authMsg = JSON.parse(mockWsInstance!.sentMessages[0]);
      expect(authMsg.type).toBe("auth");
      expect(authMsg.plex_token).toBe("test-plex-token");
      expect(authMsg.plex_username).toBe("testuser");
      expect(authMsg.plex_thumb).toBe("/thumb");
    });

    it("starts ping interval on open", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      const msgCountBefore = mockWsInstance!.sentMessages.length;

      // Advance 30 seconds to trigger ping
      vi.advanceTimersByTime(30000);

      const newMessages = mockWsInstance!.sentMessages.slice(msgCountBefore);
      const pingMsg = newMessages.find(
        (m) => JSON.parse(m).type === "ping"
      );
      expect(pingMsg).toBeDefined();
    });
  });

  // ── disconnect ──

  describe("disconnect", () => {
    it("closes the WebSocket", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      watchSync.disconnect();

      expect(mockWsInstance!.readyState).toBe(MockWebSocket.CLOSED);
    });

    it("stops reconnection attempts", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      watchSync.disconnect();

      // isConnected should be false
      expect(watchSync.isConnected).toBe(false);
    });
  });

  // ── send ──

  describe("send", () => {
    it.each(["create_session", "join_session"])("ignores an old deferred leave after %s replaces the session", async (type) => {
      watchSync.connect("ws://localhost:9847/ws", "token", "tester", "");
      await vi.advanceTimersByTimeAsync(0);
      watchSync.send({ type: "join_session", session_id: "old-session" });
      watchSync.send({ type, session_id: "new-session" });
      const sentBeforeLeave = mockWsInstance!.sentMessages.length;
      watchSync.send({ type: "leave_session", session_id: "old-session" });
      expect(mockWsInstance!.sentMessages).toHaveLength(sentBeforeLeave);
      watchSync.send({ type: "leave_session", session_id: "new-session" });
      expect(JSON.parse(mockWsInstance!.sentMessages.at(-1)!)).toEqual({ type: "leave_session" });
      expect(mockWsInstance!.sentMessages).toHaveLength(sentBeforeLeave + 1);
    });

    it("JSON-stringifies the message", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      watchSync.send({ type: "play", time: 5000 });

      const lastMsg = mockWsInstance!.sentMessages[
        mockWsInstance!.sentMessages.length - 1
      ];
      expect(JSON.parse(lastMsg)).toEqual({ type: "play", time: 5000 });
    });

    it("warns when not connected (does not throw)", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      // Don't connect, just try to send
      watchSync.send({ type: "play" });

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Cannot send")
      );
      warnSpy.mockRestore();
    });
  });

  // ── on / emit (event system) ──

  describe("on / emit", () => {
    it("listeners receive data when event fires", async () => {
      const listener = vi.fn();
      watchSync.on("auth_ok", listener);

      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      // Simulate auth_ok from server
      mockWsInstance!.simulateMessage({ type: "auth_ok", userId: 123 });

      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ type: "auth_ok", userId: 123 })
      );
    });

    it("unsubscribe removes the listener", async () => {
      const listener = vi.fn();
      const unsub = watchSync.on("auth_ok", listener);

      unsub();

      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      mockWsInstance!.simulateMessage({ type: "auth_ok" });

      expect(listener).not.toHaveBeenCalled();
    });

    it("multiple listeners on same event all fire", async () => {
      const listener1 = vi.fn();
      const listener2 = vi.fn();
      watchSync.on("session_created", listener1);
      watchSync.on("session_created", listener2);

      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      mockWsInstance!.simulateMessage({ type: "session_created", sessionId: "abc" });

      expect(listener1).toHaveBeenCalledOnce();
      expect(listener2).toHaveBeenCalledOnce();
    });
  });

  // ── Message routing ──

  describe("message routing", () => {
    it("routes 'play' to 'remote_play'", async () => {
      const listener = vi.fn();
      watchSync.on("remote_play", listener);

      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      mockWsInstance!.simulateMessage({ type: "play", time: 5000 });

      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ type: "play", time: 5000 })
      );
    });

    it("routes 'pause' to 'remote_pause'", async () => {
      const listener = vi.fn();
      watchSync.on("remote_pause", listener);

      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      mockWsInstance!.simulateMessage({ type: "pause", time: 10000 });
      expect(listener).toHaveBeenCalledOnce();
    });

    it("routes 'seek' to 'remote_seek'", async () => {
      const listener = vi.fn();
      watchSync.on("remote_seek", listener);

      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      mockWsInstance!.simulateMessage({ type: "seek", time: 120000 });
      expect(listener).toHaveBeenCalledOnce();
    });

    it("routes 'buffering' to 'remote_buffering'", async () => {
      const listener = vi.fn();
      watchSync.on("remote_buffering", listener);

      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      mockWsInstance!.simulateMessage({ type: "buffering" });
      expect(listener).toHaveBeenCalledOnce();
    });

    it("routes 'ready' to 'remote_ready'", async () => {
      const listener = vi.fn();
      watchSync.on("remote_ready", listener);

      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      mockWsInstance!.simulateMessage({ type: "ready" });
      expect(listener).toHaveBeenCalledOnce();
    });

    it("routes 'new_media' to 'new_media'", async () => {
      const listener = vi.fn();
      watchSync.on("new_media", listener);

      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      mockWsInstance!.simulateMessage({ type: "new_media", ratingKey: "42" });
      expect(listener).toHaveBeenCalledOnce();
    });
  });

  // ── isConnected ──

  describe("isConnected", () => {
    it("returns false when not connected", () => {
      expect(watchSync.isConnected).toBe(false);
    });

    it("returns true when open and authenticated", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      // Simulate auth success
      mockWsInstance!.simulateMessage({ type: "auth_ok" });

      expect(watchSync.isConnected).toBe(true);
    });

    it("returns false when open but not authenticated", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      // Not authenticated yet
      expect(watchSync.isConnected).toBe(false);
    });

    it("returns false after disconnect", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);
      mockWsInstance!.simulateMessage({ type: "auth_ok" });

      watchSync.disconnect();

      expect(watchSync.isConnected).toBe(false);
    });
  });

  // ── Reconnection ──

  describe("reconnection", () => {
    it("schedules reconnect when connection closes unexpectedly", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      const firstInstance = mockWsInstance;

      // Simulate unexpected close
      firstInstance!.simulateClose();

      // Advance past reconnect delay
      await vi.advanceTimersByTimeAsync(1100);

      // A new connection should have been created
      expect(mockWsInstance).not.toBe(firstInstance);
    });

    it("times out a blackholed handshake and cancels the deadline on disconnect", async () => {
      const open = vi.spyOn(MockWebSocket.prototype, "simulateOpen").mockImplementation(() => {});
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);
      const first = mockWsInstance;
      const before = mockSockets.length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(first!.readyState).toBe(MockWebSocket.CLOSED);
      await vi.advanceTimersByTimeAsync(1000);
      expect(mockSockets.length).toBe(before + 1);
      watchSync.disconnect();
      await vi.advanceTimersByTimeAsync(60000);
      expect(mockSockets.length).toBe(before + 1);
      open.mockRestore();
    });

    it("bounds failed reconnects and lets an explicit connect retry", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);
      const before = mockSockets.length;
      for (let attempt = 0; attempt < 5; attempt++) {
        mockWsInstance!.simulateClose();
        await vi.advanceTimersByTimeAsync(31000);
      }
      expect(mockSockets.length - before).toBe(3);
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);
      expect(mockSockets.length - before).toBe(4);
    });

    it("keeps the relay's refusal and stops reconnecting until an explicit connect", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);
      const before = mockSockets.length;
      mockWsInstance!.simulateMessage({ type: "auth_error", reason: "You're not authorized" });
      mockWsInstance!.simulateClose();
      await vi.advanceTimersByTimeAsync(60000);
      expect(mockSockets.length).toBe(before);
      expect(watchSync.refusal).toBe("You're not authorized");

      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      expect(watchSync.refusal).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(mockSockets.length).toBe(before + 1);
    });

    it("still reconnects after an auth_error that is not a refusal", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);
      const before = mockSockets.length;
      mockWsInstance!.simulateMessage({ type: "auth_error", reason: "Too many authentication attempts; try again later" });
      mockWsInstance!.simulateClose();
      await vi.advanceTimersByTimeAsync(1100);
      expect(mockSockets.length).toBe(before + 1);
      expect(watchSync.refusal).toBeNull();
    });

    it("does not reconnect after explicit disconnect", async () => {
      watchSync.connect("ws://localhost:9847/ws", "test-plex-token", "testuser", "/thumb");
      await vi.advanceTimersByTimeAsync(0);

      watchSync.disconnect();

      // Advance well past any reconnect delay
      await vi.advanceTimersByTimeAsync(60000);

      // No new connection should have been created after disconnect
      // (the instance from disconnect's close might be the same)
      expect(watchSync.isConnected).toBe(false);
    });
  });
});
