import { createPin, FAST_POLL_INTERVAL_MS, FAST_POLL_WINDOW_MS, getAuthUrl, POLL_INTERVAL_MS, pollForAuth } from "./plex-auth";

// Mock storage module
vi.mock("./storage", () => ({
  getClientIdentifier: vi.fn().mockResolvedValue("test-client-id"),
}));

// Mock fetch
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

// Mock plex-api to use our mockFetch via timedFetch
vi.mock("./plex-api", () => ({
  timedFetch: (...args: unknown[]) => mockFetch(...args),
}));

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    json: () => Promise.resolve(data),
  } as Response;
}

describe("plex-auth", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  // ── createPin ──

  describe("createPin", () => {
    it("POSTs to /pins and returns PlexPin", async () => {
      const pinData = {
        id: 12345,
        code: "ABCD1234",
        product: "Prexu",
        trusted: false,
        clientIdentifier: "test-client-id",
        authToken: null,
        expiresAt: "2025-01-01T00:00:00Z",
      };

      mockFetch.mockResolvedValueOnce(jsonResponse(pinData));

      const pin = await createPin();

      expect(pin).toEqual(pinData);

      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://clients.plex.tv/api/v2/pins");
      expect(options.method).toBe("POST");
      expect(options.body).toBe("strong=true");
      expect(options.headers["X-Plex-Client-Identifier"]).toBe("test-client-id");
    });

    it("throws on non-ok response", async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({}, 500));
      await expect(createPin()).rejects.toThrow("Failed to create PIN");
    });
  });

  // ── getAuthUrl ──

  describe("getAuthUrl", () => {
    it("constructs URL with clientID and code params", async () => {
      const url = await getAuthUrl("TESTCODE");

      expect(url).toContain("https://app.plex.tv/auth#?");
      expect(url).toContain("clientID=test-client-id");
      expect(url).toContain("code=TESTCODE");
      expect(url).toContain("context%5Bdevice%5D%5Bproduct%5D=Prexu");
    });
  });

  // ── pollForAuth ──

  describe("pollForAuth", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("returns token when found on first poll", async () => {
      mockFetch.mockResolvedValueOnce(
        jsonResponse({
          id: 1,
          code: "ABC",
          authToken: "found-token",
          expiresAt: new Date(Date.now() + 600000).toISOString(),
        })
      );

      const token = await pollForAuth(1);
      expect(token).toBe("found-token");
    });

    it("polls multiple times until token appears", async () => {
      // First poll: no token yet
      mockFetch.mockResolvedValueOnce(
        jsonResponse({
          id: 1,
          authToken: null,
          expiresAt: new Date(Date.now() + 600000).toISOString(),
        })
      );

      // Second poll: token available
      mockFetch.mockResolvedValueOnce(
        jsonResponse({
          id: 1,
          authToken: "my-token",
          expiresAt: new Date(Date.now() + 600000).toISOString(),
        })
      );

      const pollPromise = pollForAuth(1);

      // Advance past first poll interval
      await vi.advanceTimersByTimeAsync(2100);

      const token = await pollPromise;
      expect(token).toBe("my-token");
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("polls every 500 ms during the first 30 s, then backs off to 2 s", async () => {
      const pending = () =>
        jsonResponse({ id: 1, authToken: null, expiresAt: new Date(Date.now() + 600000).toISOString() });
      mockFetch.mockImplementation(async () => pending());

      const pollPromise = pollForAuth(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(FAST_POLL_INTERVAL_MS);
      expect(mockFetch).toHaveBeenCalledTimes(2);

      // Through the end of the fast window: one poll per 500 ms.
      await vi.advanceTimersByTimeAsync(FAST_POLL_WINDOW_MS - FAST_POLL_INTERVAL_MS);
      const atWindowEnd = mockFetch.mock.calls.length;
      expect(atWindowEnd).toBe(FAST_POLL_WINDOW_MS / FAST_POLL_INTERVAL_MS + 1);

      // After the window: no new poll before 2 s have passed.
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS - 1);
      expect(mockFetch).toHaveBeenCalledTimes(atWindowEnd);
      await vi.advanceTimersByTimeAsync(1);
      expect(mockFetch).toHaveBeenCalledTimes(atWindowEnd + 1);

      mockFetch.mockResolvedValueOnce(
        jsonResponse({ id: 1, authToken: "late-token", expiresAt: new Date(Date.now() + 600000).toISOString() }),
      );
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      await expect(pollPromise).resolves.toBe("late-token");
    });

    it("keeps polling when the local clock is hours ahead of plex.tv", async () => {
      // Server times 8 h behind this machine, as on a VM that reads a UTC RTC as local time.
      const serverNow = Date.now() - 8 * 3600_000;
      const pin = {
        id: 1,
        createdAt: new Date(serverNow).toISOString(),
        expiresAt: new Date(serverNow + 1800_000).toISOString(),
      };
      mockFetch.mockResolvedValueOnce(jsonResponse({ ...pin, authToken: null }));
      mockFetch.mockResolvedValueOnce(jsonResponse({ ...pin, authToken: "skewed-token" }));

      const pollPromise = pollForAuth(1);
      await vi.advanceTimersByTimeAsync(FAST_POLL_INTERVAL_MS + 10);

      await expect(pollPromise).resolves.toBe("skewed-token");
    });

    it("expires once the server-stated lifetime has elapsed locally", async () => {
      // Local clock behind plex.tv: the wall-clock check alone would never expire it.
      const serverNow = Date.now() + 8 * 3600_000;
      mockFetch.mockImplementation(async () =>
        jsonResponse({
          id: 1,
          authToken: null,
          createdAt: new Date(serverNow).toISOString(),
          expiresAt: new Date(serverNow + 3000).toISOString(),
        }),
      );

      const pollPromise = pollForAuth(1);
      const rejected = expect(pollPromise).rejects.toThrow("PIN has expired");
      await vi.advanceTimersByTimeAsync(2900);
      expect(mockFetch.mock.calls.length).toBeGreaterThan(1);
      await vi.advanceTimersByTimeAsync(600);
      await rejected;
    });

    it("throws when PIN has expired", async () => {
      mockFetch.mockResolvedValueOnce(
        jsonResponse({
          id: 1,
          authToken: null,
          expiresAt: new Date(Date.now() - 1000).toISOString(), // Already expired
        })
      );

      await expect(pollForAuth(1)).rejects.toThrow("PIN has expired");
    });

    it("throws on non-ok response", async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({}, 404));
      await expect(pollForAuth(1)).rejects.toThrow("Failed to check PIN: 404");
    });

    it("calls correct endpoint", async () => {
      mockFetch.mockResolvedValueOnce(
        jsonResponse({ id: 999, authToken: "token", expiresAt: "2099-01-01" })
      );

      await pollForAuth(999);

      expect(mockFetch.mock.calls[0][0]).toContain(
        "https://clients.plex.tv/api/v2/pins/999"
      );
    });
  });
});


describe("authentication cancellation", () => {
  beforeEach(() => { mockFetch.mockReset(); vi.useFakeTimers(); });
  afterEach(() => vi.useRealTimers());

  it("does not fetch for an already aborted poll", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(pollForAuth(1, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("cancels the polling delay without leaving a timer or another request", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ authToken: null, expiresAt: "2099-01-01" }));
    const controller = new AbortController();
    const pending = pollForAuth(1, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10000);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("passes cancellation to the request and rejects a late response body", async () => {
    let finish!: (value: unknown) => void;
    mockFetch.mockResolvedValue({ ok: true, json: () => new Promise(resolve => { finish = resolve; }) });
    const controller = new AbortController();
    const pending = pollForAuth(1, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    expect(mockFetch.mock.calls[0][1].signal).toBe(controller.signal);
    controller.abort();
    finish({ authToken: "stale-token" });
    await rejected;
  });

  it("passes cancellation to PIN creation", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: 1 }));
    const controller = new AbortController();
    await createPin(controller.signal);
    expect(mockFetch.mock.calls[0][1].signal).toBe(controller.signal);
  });
});
