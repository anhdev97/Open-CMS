import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../admin/src/lib/api-error';
import {
  fetchSignInMethods, previewSignInMethods, saveSignInMethods, signInError, signInMethodsDirty, type SignInMethods,
} from '../../admin/src/lib/customer-auth';
import { enUS } from '../../admin/src/i18n/messages/en-US';
import { settingsItems } from '../../admin/src/navigation';
import { routePermission } from '../../admin/src/lib/can';
import { matchRoute } from '../../admin/src/router/match';

const ON: SignInMethods = {
  email: { enabled: true, otp: true, password: true },
  phone: { enabled: true, otp: true, password: true },
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

function stub(...responses: Response[]) {
  const f = vi.fn();
  for (const r of responses) f.mockResolvedValueOnce(r);
  vi.stubGlobal('fetch', f);
  return f;
}

describe('customer sign-in settings client', () => {
  it('reads the methods', async () => {
    const f = stub(json(200, { methods: ON }));
    await expect(fetchSignInMethods()).resolves.toEqual(ON);
    expect(f.mock.calls[0]![0]).toBe('/api/admin/customer-auth/settings');
  });

  it('previews with POST /preview and returns the affected count', async () => {
    const f = stub(json(200, { affectedCustomers: 3 }));
    const next = { ...ON, phone: { enabled: false, otp: false, password: false } };
    await expect(previewSignInMethods(next)).resolves.toBe(3);
    const [url, init] = f.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('/api/admin/customer-auth/settings/preview');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ methods: next });
  });

  it('saves with PUT', async () => {
    const f = stub(json(200, { methods: ON }));
    await saveSignInMethods(ON);
    const [url, init] = f.mock.calls[0]! as [string, RequestInit];
    expect([url, init.method]).toEqual(['/api/admin/customer-auth/settings', 'PUT']);
  });

  it('detects changes', () => {
    expect(signInMethodsDirty(ON, ON)).toBe(false);
    expect(signInMethodsDirty(ON, { ...ON, email: { ...ON.email, otp: false } })).toBe(true);
  });

  it('shows no_sign_in_method and otp_sender_missing in the active locale, keeping the code', () => {
    const a = signInError(new ApiError(422, 'no_sign_in_method', 'raw')) as ApiError;
    expect([a.code, a.message]).toEqual(['no_sign_in_method', enUS.customerSignIn.errors.no_sign_in_method]);
    const b = signInError(new ApiError(409, 'otp_sender_missing', 'raw')) as ApiError;
    expect(b.message).toBe(enUS.customerSignIn.errors.otp_sender_missing);
    const other = new ApiError(500, 'boom', 'Boom');
    expect(signInError(other)).toBe(other);
  });
});

describe('customer sign-in navigation', () => {
  it('has a settings item and a guarded route', () => {
    expect(settingsItems.find((i) => i.to === '/settings/customer-sign-in')).toMatchObject({ permission: 'settings.customer-auth' });
    expect(matchRoute(['settings', 'customer-sign-in']).id).toBe('settingsCustomerSignIn');
    expect(routePermission('settingsCustomerSignIn')).toBe('settings.customer-auth');
  });
});
