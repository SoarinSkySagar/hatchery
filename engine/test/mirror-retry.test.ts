import { afterEach, expect, test, vi } from 'vitest';
import { mirrorGet } from '../src/hedera/mirror';

afterEach(() => vi.unstubAllGlobals());

test('a 502 from the mirror is retried, a 404 is not', async () => {
  const codes = [502, 200];
  const f = vi.fn(async () => new Response('{}', { status: codes.shift() ?? 200 }));
  vi.stubGlobal('fetch', f);
  expect((await mirrorGet('https://m/x', 3)).status).toBe(200);
  expect(f).toHaveBeenCalledTimes(2);

  const g = vi.fn(async () => new Response('{}', { status: 404 }));
  vi.stubGlobal('fetch', g);
  expect((await mirrorGet('https://m/y', 3)).status).toBe(404);
  expect(g).toHaveBeenCalledTimes(1);
});
