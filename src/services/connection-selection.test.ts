import { findBestConnection, CONNECTIVITY_TIMEOUT_MS } from './plex-api';
import type { PlexConnection } from '../types/plex';
vi.mock('./storage', () => ({ getClientIdentifier: vi.fn().mockResolvedValue('test-client') }));
const connection = (uri: string, local = true, relay = false): PlexConnection => ({ uri, local, relay, address: 'example.test', port: 32400, protocol: 'http' });
const response = (ok = true) => new Response('', { status: ok ? 200 : 503 });
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { localStorage.clear(); vi.useFakeTimers(); fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const hang = (_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
 init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
});
it('returns a fast local peer without waiting for a dead local and aborts the loser', async () => {
 fetchMock.mockImplementation((url, init) => url.includes('dead') ? hang(url, init) : Promise.resolve(response()));
 const result = await findBestConnection([connection('http://dead'), connection('http://fast')], 'test');
 expect(result?.uri).toBe('http://fast');
 expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
 expect(fetchMock).toHaveBeenCalledTimes(2);
});
it('holds a faster relay until direct candidates fail, without retrying the timeout', async () => {
 fetchMock.mockImplementation((url, init) => url.includes('dead') ? hang(url, init) : Promise.resolve(response()));
 let settled = false;
 const result = findBestConnection([connection('http://dead'), connection('http://relay', false, true)], 'test').then(r => { settled = true; return r; });
 await vi.advanceTimersByTimeAsync(CONNECTIVITY_TIMEOUT_MS - 1);
 expect(settled).toBe(false);
 await vi.advanceTimersByTimeAsync(1);
 expect((await result)?.uri).toBe('http://relay');
 expect(fetchMock).toHaveBeenCalledTimes(2);
});
it('starts with the last successful advertised URI on the next discovery', async () => {
 fetchMock.mockImplementation((url) => Promise.resolve(response(!url.includes('bad'))));
 const connections = [connection('http://bad'), connection('http://good')];
 await findBestConnection(connections, 'test', 'server-id');
 fetchMock.mockClear();
 await findBestConnection(connections, 'test', 'server-id');
 expect(fetchMock.mock.calls[0]![0]).toBe('http://good/identity');
 expect(localStorage.getItem('prexu_connection:server-id')).toBe('"http://good"');
});
it('never probes a remembered URI that is no longer advertised', async () => {
 localStorage.setItem('prexu_connection:server-id', '"http://untrusted"');
 fetchMock.mockResolvedValue(response());
 await findBestConnection([connection('http://current')], 'test', 'server-id');
 expect(fetchMock.mock.calls.map(c => c[0])).toEqual(['http://current/identity']);
});
it('returns null when every candidate fails or none exist', async () => {
 fetchMock.mockResolvedValue(response(false));
 expect(await findBestConnection([connection('http://bad')], 'test')).toBeNull();
 expect(await findBestConnection([], 'test')).toBeNull();
});
