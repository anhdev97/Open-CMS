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
  vi.unstubAllGlobals();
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

describe('useSignOut ordering and failures', () => {
  it('order is signOut -> refresh -> followRedirect', async () => {
    const f = fakeFetch();
    const client = createClient({ fetch: f.fetch });
    const order: string[] = [];
    const real = client.auth.signOut.bind(client.auth);
    vi.spyOn(client.auth, 'signOut').mockImplementation(async (o) => { order.push('signOut'); return real(o); });
    vi.spyOn(client.auth, 'me').mockImplementation(async () => { order.push('me'); return null; });
    vi.spyOn(client.auth, 'followRedirect').mockImplementation(() => { order.push('follow'); });
    const { result } = renderHook(() => useSignOut(), { wrapper: wrapperFor({ client, initialCustomer: alice }) });
    await act(async () => { await result.current(); });
    expect(order).toEqual(['signOut', 'me', 'follow']);
  });

  it('still navigates when refresh() rejects after a successful logout', async () => {
    const f = fakeFetch();
    const client = createClient({ fetch: f.fetch });
    vi.spyOn(client.auth, 'me').mockRejectedValue(new Error('boom'));
    const follow = vi.spyOn(client.auth, 'followRedirect').mockImplementation(() => {});
    const { result } = renderHook(() => useSignOut(), { wrapper: wrapperFor({ client, initialCustomer: alice }) });
    await act(async () => { await result.current().catch(() => {}); });
    expect(follow).toHaveBeenCalledWith({ redirectTo: '/bye' });
  });
});

describe('provider lifecycle', () => {
  it('StrictMode: one me() call', async () => {
    const f = fakeFetch();
    const client = createClient({ fetch: f.fetch });
    const { result } = renderHook(() => useCustomer(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <React.StrictMode><OpenCloudCmsProvider client={client}>{children}</OpenCloudCmsProvider></React.StrictMode>
      ),
    });
    await waitFor(() => expect(result.current.customer).toEqual(alice));
    expect(f.meCalls()).toBe(1);
  });

  it('unmount before me() resolves: no state update / warning', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const client = createClient({ fetch: (async () => { await gate; return json(200, alice); }) as unknown as typeof fetch });
    const { unmount } = renderHook(() => useCustomer(), { wrapper: wrapperFor({ client }) });
    unmount();
    await act(async () => { release(); await gate; });
    expect(err).not.toHaveBeenCalled();
  });

  it('me() failure: customer null, loading false', async () => {
    const client = createClient({ fetch: (async () => json(500, { error: { code: 'x', message: 'x' } })) as unknown as typeof fetch });
    const { result } = renderHook(() => useCustomer(), { wrapper: wrapperFor({ client }) });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.customer).toBeNull();
  });

  it('only the latest refresh() result applies', async () => {
    const client = createClient({ fetch: fakeFetch().fetch });
    const resolvers: ((c: typeof alice | null) => void)[] = [];
    vi.spyOn(client.auth, 'me').mockImplementation(() => new Promise((r) => { resolvers.push(r); }));
    const { result } = renderHook(() => useCustomer(), { wrapper: wrapperFor({ client, initialCustomer: null }) });
    let p1!: Promise<void>, p2!: Promise<void>;
    act(() => { p1 = result.current.refresh(); p2 = result.current.refresh(); });
    await act(async () => { resolvers[1](alice); await p2; });
    await act(async () => { resolvers[0](null); await p1; });
    expect(result.current.customer).toEqual(alice);
  });

  it('useClient / useSignIn consumers do not re-render on customer changes', async () => {
    const f = fakeFetch();
    const client = createClient({ fetch: f.fetch });
    let renders = 0;
    function Probe() { useClient(); useSignIn(); renders++; return null; }
    const { result } = renderHook(() => useCustomer(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <OpenCloudCmsProvider client={client}><Probe />{children}</OpenCloudCmsProvider>
      ),
    });
    await waitFor(() => expect(result.current.customer).toEqual(alice));
    expect(renders).toBe(1);
  });
});

describe('outside the provider', () => {
  it.each([['useClient', useClient], ['useCustomer', useCustomer], ['useSignIn', useSignIn], ['useSignOut', useSignOut]])('%s throws', (_n, hook) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => (hook as () => unknown)())).toThrow('OpenCloudCmsProvider is missing');
  });
});

describe('default content client is chosen at call time', () => {
  it('server (no window) default is a loopback client, process-cached', () => {
    vi.stubGlobal('window', undefined);
    setDefaultClientFactory(undefined);
    const a = defaultClient();
    expect(a.options.baseUrl).toBe('http://127.0.0.1:4000');
    expect(defaultClient()).toBe(a);
  });

  it('browser (window defined) → same-origin cookie client, regardless of load order', () => {
    setDefaultClientFactory(undefined);
    const c = defaultClient();
    expect(c.options.baseUrl).toBe('');
  });
});
