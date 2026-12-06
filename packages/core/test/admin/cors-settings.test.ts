import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../admin/src/lib/api-error';
import {
  corsError, createCorsOrigin, deleteCorsOrigin, fetchCorsOrigins, parseRedirectUris, updateCorsOrigin,
} from '../../admin/src/lib/cors-origins';
import { enUS } from '../../admin/src/i18n/messages/en-US';
import { settingsItems } from '../../admin/src/navigation';
import { routePermission } from '../../admin/src/lib/can';
import { matchRoute } from '../../admin/src/router/match';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

function stub(...responses: Response[]) {
  const f = vi.fn();
  for (const r of responses) f.mockResolvedValueOnce(r);
  vi.stubGlobal('fetch', f);
  return f;
}

const row = { id: 'o1', origin: 'https://shop.example.com', label: 'Shop', allowContent: true, allowCustomer: true, redirectUris: ['https://shop.example.com/cb'] };

describe('CORS origins client', () => {
  it('lists DB origins and config origins', async () => {
    const f = stub(json(200, { data: [row], config: ['https://static.example.com'] }));
    await expect(fetchCorsOrigins()).resolves.toEqual({ data: [row], config: ['https://static.example.com'] });
    expect(f.mock.calls[0]![0]).toBe('/api/admin/cors-origins');
  });

  it('adds an origin with redirect URIs', async () => {
    const f = stub(json(201, { data: row }));
    await expect(createCorsOrigin({ origin: row.origin, redirectUris: row.redirectUris })).resolves.toEqual(row);
    const [url, init] = f.mock.calls[0]! as [string, RequestInit];
    expect([url, init.method]).toEqual(['/api/admin/cors-origins', 'POST']);
    expect(JSON.parse(init.body as string)).toEqual({ origin: row.origin, redirectUris: row.redirectUris });
  });

  it('edits with PATCH and deletes with DELETE', async () => {
    const f = stub(json(200, { data: row }), new Response(null, { status: 204 }));
    await updateCorsOrigin('o1', { label: 'Shop' });
    await deleteCorsOrigin('o1');
    expect((f.mock.calls[0]! as [string, RequestInit])[1].method).toBe('PATCH');
    expect(f.mock.calls[0]![0]).toBe('/api/admin/cors-origins/o1');
    expect((f.mock.calls[1]! as [string, RequestInit])[1].method).toBe('DELETE');
  });

  it('parses redirect URIs one per line, trimmed and unique', () => {
    expect(parseRedirectUris(' https://a/x \n\nhttps://a/y,https://a/x\n')).toEqual(['https://a/x', 'https://a/y']);
    expect(parseRedirectUris('')).toEqual([]);
  });

  it('turns invalid_origin, invalid_redirect_uri and origin_taken into active-locale messages', () => {
    for (const code of ['invalid_origin', 'invalid_redirect_uri', 'origin_taken'] as const) {
      const e = corsError(new ApiError(422, code, 'raw')) as ApiError;
      expect(e.code).toBe(code);
      expect(e.message).toBe(enUS.corsSettings.errors[code]);
    }
    const other = new ApiError(500, 'boom', 'Boom');
    expect(corsError(other)).toBe(other);
  });
});

describe('CORS navigation', () => {
  it('has a settings item and a guarded route', () => {
    expect(settingsItems.find((i) => i.to === '/settings/cors')).toMatchObject({ permission: 'settings.cors' });
    expect(matchRoute(['settings', 'cors']).id).toBe('settingsCors');
    expect(routePermission('settingsCors')).toBe('settings.cors');
  });
});
