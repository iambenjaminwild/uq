import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UsdbClient } from '../usdb.js';

const listing = `<table><tr class="list_tr1" data-songid="42" data-video="1">
  <td><source src="preview.mp3"></td><td><img src="art.jpg"></td>
  <td>Earth &amp; Sky</td><td>Night [DUET]</td><td>Pop</td><td>2020</td>
  <td>UK</td><td>Yes</td><td>English</td><td>Chris</td><td>4.5</td>
</tr></table>There are 1 results`;
const fetchMock = vi.fn<typeof fetch>();
let client: UsdbClient;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock.mockReset());
  client = new UsdbClient({ baseUrl: 'https://example.invalid' }, '1.2.3');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shares in-flight lookups and parses USDB row metadata without another network call', async () => {
  fetchMock.mockResolvedValueOnce(new Response(listing));
  const [a, b] = await Promise.all([client.listSongs(), client.listSongs()]);
  expect(a).toEqual(b);
  expect((await client.listSongs()).songs).toMatchObject([{
    id: 42, artist: 'Earth & Sky', title: 'Night [DUET]', creator: 'Chris',
    rating: '4.5', language: 'English', duet: true, video: true, audioUrl: 'preview.mp3',
  }]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('user-agent')).toContain('UltraQueue/1.2.3');
});

it('uses a labelled last-good page for outages or broken rows, never after session expiry', async () => {
  fetchMock.mockResolvedValueOnce(new Response(listing))
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(new Response('<tr class="list_tr1">bad</tr>'))
    .mockResolvedValueOnce(new Response('Please login'));
  const page = await client.listSongs();
  for (let i = 0; i < 2; i++) {
    vi.advanceTimersByTime(61_000);
    expect(await client.listSongs()).toEqual({ ...page, stale: true });
  }
  vi.advanceTimersByTime(61_000);
  await expect(client.listSongs()).rejects.toThrow('session expired');
});

it('honours Retry-After across covers and catalogue pages', async () => {
  fetchMock.mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '10' } }))
    .mockResolvedValueOnce(new Response('There are 0 results'));
  await expect(client.listSongs()).rejects.toThrow('Retry in 10s');
  expect(await client.cover(42)).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(10_001);
  expect(await client.listSongs()).toEqual({ songs: [], total: 0 });
});

it('stops requests after repeated upstream failures and recovers after cooldown', async () => {
  fetchMock.mockImplementation(async () => new Response('', { status: 502 }));
  for (let i = 0; i < 4; i++) {
    await expect(client.listSongs()).rejects.toThrow('HTTP 502');
    vi.advanceTimersByTime(500);
  }
  await expect(client.listSongs()).rejects.toThrow('temporarily unavailable');
  expect(fetchMock).toHaveBeenCalledTimes(4);
  vi.advanceTimersByTime(30_000);
  fetchMock.mockResolvedValueOnce(new Response(listing));
  expect((await client.listSongs()).total).toBe(1);
});
