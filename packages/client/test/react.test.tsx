// @vitest-environment jsdom
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/index';
import { OpenCloudCmsProvider, useClient, useCustomer, useSignIn, useSignOut } from '../src/react/provider';
import { defaultClient, setDefaultClientFactory } from '../src/core/default-client';

const alice = { id: 'c1', name: 'Alice', identifiers: [] };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fakeFetch(handler?: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; method: string }[] = [];
  let signedIn = true;
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    if (handler) return handler(url, init);
    if (url.endsWith('/api/customer/auth/me')) return signedIn ? json(200, alice) : json(401, { error: { code: 'unauthenticated', message: 'x' } });
    if (url.endsWith('/api/customer/auth/logout')) {
      signedIn = false;
      return json(200, { redirectTo: '/bye' });
    }
    return json(404, { error: { code: 'http_404', message: 'x' } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls, meCalls: () => calls.filter((c) => c.url.endsWith('/auth/me')).length };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function wrapperFor(props: Omit<React.ComponentProps<typeof OpenCloudCmsProvider>, 'children'>) {
  return ({ children }: { children: React.ReactNode }) => <OpenCloudCmsProvider {...props}>{children}</OpenCloudCmsProvider>;
}

describe('OpenCloudCmsProvider / useCustomer', () => {
  it('two consumers share one me() call', async () => {
    const f = fakeFetch();
    const client = createClient({ fetch: f.fetch });
    const seen: unknown[] = [];
    function A() {
      seen.push(useCustomer().customer);
      return null;
    }
    function B() {
      useCustomer();
      return null;
    }
    render(<OpenCloudCmsProvider client={client}><A /><B /></OpenCloudCmsProvider>);
    await waitFor(() => expect(seen.at(-1)).toEqual(alice));
    expect(f.meCalls()).toBe(1);
  });

  it('loading is true until me() resolves', async () => {
    const f = fakeFetch();
    const { result } = renderHook(() => useCustomer(), { wrapper: wrapperFor({ client: createClient({ fetch: f.fetch }) }) });
    expect(result.current.loading).toBe(true);
    expect(result.current.customer).toBeNull();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.customer).toEqual(alice);
  });

  it('initialCustomer → no fetch', async () => {
    const f = fakeFetch();
    const { result } = renderHook(() => useCustomer(), { wrapper: wrapperFor({ client: createClient({ fetch: f.fetch }), initialCustomer: alice }) });
    expect(result.current).toMatchObject({ customer: alice, loading: false });
    await act(async () => {});
    expect(f.meCalls()).toBe(0);
  });

  it('initialCustomer null → signed out, no fetch', async () => {
    const f = fakeFetch();
    const { result } = renderHook(() => useCustomer(), { wrapper: wrapperFor({ client: createClient({ fetch: f.fetch }), initialCustomer: null }) });
    expect(result.current).toMatchObject({ customer: null, loading: false });
    await act(async () => {});
    expect(f.meCalls()).toBe(0);
  });

  it('refresh() refetches', async () => {
    const f = fakeFetch();
    const { result } = renderHook(() => useCustomer(), { wrapper: wrapperFor({ client: createClient({ fetch: f.fetch }), initialCustomer: null }) });
    await act(async () => {
      await result.current.refresh();
    });
    expect(f.meCalls()).toBe(1);
    expect(result.current.customer).toEqual(alice);
  });

  it('without a client prop it builds a same-origin client', async () => {
    const f = fakeFetch();
    vi.stubGlobal('fetch', f.fetch);
    const { result } = renderHook(() => ({ c: useClient(), u: useCustomer() }), { wrapper: wrapperFor({}) });
    expect(result.current.c.options.baseUrl).toBe('');
    await waitFor(() => expect(result.current.u.customer).toEqual(alice));
    vi.unstubAllGlobals();
  });
});

describe('useSignOut / useSignIn', () => {
  it('posts logout, refreshes (customer becomes null), then follows redirectTo', async () => {
    const f = fakeFetch();
    const client = createClient({ fetch: f.fetch });
    const follow = vi.spyOn(client.auth, 'followRedirect').mockImplementation(() => {});
    const { result } = renderHook(() => ({ out: useSignOut(), u: useCustomer() }), { wrapper: wrapperFor({ client }) });
    await waitFor(() => expect(result.current.u.customer).toEqual(alice));
    await act(async () => {
      await result.current.out();
    });
    expect(f.calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/customer/auth/logout'))).toBe(true);
    expect(result.current.u.customer).toBeNull();
    expect(f.meCalls()).toBe(2);
    expect(follow).toHaveBeenCalledWith({ redirectTo: '/bye' });
  });

  it('useSignOut does not navigate inside signOut itself (navigate: false)', async () => {
    const f = fakeFetch();
    const client = createClient({ fetch: f.fetch });
    const signOut = vi.spyOn(client.auth, 'signOut');
    vi.spyOn(client.auth, 'followRedirect').mockImplementation(() => {});
    const { result } = renderHook(() => useSignOut(), { wrapper: wrapperFor({ client, initialCustomer: alice }) });
    await act(async () => {
      await result.current();
    });
    expect(signOut).toHaveBeenCalledWith({ navigate: false });
  });

  it('useSignIn delegates to client.auth.signIn', () => {
    const client = createClient({ fetch: fakeFetch().fetch });
    const signIn = vi.spyOn(client.auth, 'signIn').mockImplementation(() => {});
    const { result } = renderHook(() => useSignIn(), { wrapper: wrapperFor({ client, initialCustomer: null }) });
    result.current('/cart');
    expect(signIn).toHaveBeenCalledWith('/cart');
  });
});

describe('outside the provider', () => {
  it.each([['useClient', useClient], ['useCustomer', useCustomer], ['useSignIn', useSignIn], ['useSignOut', useSignOut]])('%s throws', (_n, hook) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => (hook as () => unknown)())).toThrow('OpenCloudCmsProvider is missing');
  });
});

describe('default content client is chosen at call time', () => {
  it('browser (window defined) → same-origin cookie client, regardless of load order', () => {
    setDefaultClientFactory(undefined);
    const c = defaultClient();
    expect(c.options.baseUrl).toBe('');
  });
});
