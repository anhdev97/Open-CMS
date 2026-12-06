// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionRunner, createClient, defineActionClient } from '../src/index';
import { OpenCloudCmsProvider, useAction, useActionRunner, useCustomer } from '../src/react/provider';

const alice = { id: 'c1', name: 'Alice', identifiers: [] };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function fakeFetch(onAction: () => Response | Promise<Response>) {
  let signedIn = true;
  const urls: string[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.endsWith('/api/customer/auth/me')) return signedIn ? json(200, alice) : json(401, { error: { code: 'unauthenticated', message: 'x' } });
    if (url.endsWith('/api/customer/auth/logout')) {
      signedIn = false;
      return json(200, { redirectTo: '/' });
    }
    if (url.endsWith('/api/actions/manifest')) return json(200, { actions: [{ name: 'ping', params: [] }] });
    return onAction();
  }) as unknown as typeof globalThis.fetch;
  return { fetch, urls };
}

beforeEach(() => {
  vi.stubGlobal('location', { assign: vi.fn(), reload: vi.fn(), pathname: '/', search: '', origin: 'https://shop.test', href: 'https://shop.test/' });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useAction / useActionRunner', () => {
  it('useAction exposes pending true during the call, then result', async () => {
    const gate = deferred<Response>();
    const f = fakeFetch(() => gate.promise);
    const client = createClient({ fetch: f.fetch });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <OpenCloudCmsProvider client={client} initialCustomer={alice}>{children}</OpenCloudCmsProvider>
    );
    const { result } = renderHook(() => useAction('ping'), { wrapper });
    expect(result.current).toMatchObject({ pending: false, error: null, result: undefined });
    let done!: Promise<unknown>;
    act(() => {
      done = result.current.run({ params: { a: 1 } });
    });
    expect(result.current.pending).toBe(true);
    gate.resolve(json(200, { ok: true, result: { n: 7 } }));
    await act(async () => {
      await done;
    });
    expect(result.current).toMatchObject({ pending: false, error: null, result: { n: 7 } });
    expect(f.urls.filter((u) => u.startsWith('POST /api/actions/ping'))).toHaveLength(1);
  });

  it('useAction run() while pending returns the in-flight run (one POST)', async () => {
    const gate = deferred<Response>();
    const f = fakeFetch(() => gate.promise);
    const client = createClient({ fetch: f.fetch });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <OpenCloudCmsProvider client={client} initialCustomer={alice}>{children}</OpenCloudCmsProvider>
    );
    const { result } = renderHook(() => useAction('ping'), { wrapper });
    let a!: Promise<unknown>;
    let b!: Promise<unknown>;
    act(() => {
      a = result.current.run();
    });
    act(() => {
      b = result.current.run();
    });
    gate.resolve(json(200, { ok: true, result: 'same' }));
    let ra: unknown;
    let rb: unknown;
    await act(async () => {
      [ra, rb] = await Promise.all([a, b]);
    });
    expect(ra).toEqual({ ok: true, result: 'same' });
    expect(rb).toBe(ra);
    expect(f.urls.filter((u) => u.startsWith('POST /api/actions/ping'))).toHaveLength(1);
    expect(result.current.pending).toBe(false);
    // Once settled, a new run posts again.
    await act(async () => {
      await result.current.run();
    });
    expect(f.urls.filter((u) => u.startsWith('POST /api/actions/ping'))).toHaveLength(2);
  });

  it('inline actions / ui props keep the same runner across renders, and the latest hooks are used', async () => {
    const f = fakeFetch(() => json(200, { ok: true, result: 1 }));
    const client = createClient({ fetch: f.fetch });
    const seen: string[] = [];
    let tag = 'first';
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <OpenCloudCmsProvider
        client={client}
        initialCustomer={alice}
        ui={{ toast: () => {} }}
        actions={[defineActionClient('ping', { onSuccess: () => { seen.push(tag); } })]}
      >
        {children}
      </OpenCloudCmsProvider>
    );
    const { result, rerender } = renderHook(() => useActionRunner(), { wrapper });
    const before = result.current;
    tag = 'second';
    rerender();
    expect(result.current).toBe(before);
    await act(async () => {
      await result.current.run(null, { name: 'ping', params: {} });
    });
    expect(seen).toEqual(['second']);
  });

  it('useAction exposes the error of a failed run', async () => {
    const f = fakeFetch(() => json(422, { error: { code: 'out_of_stock', message: 'x' } }));
    const client = createClient({ fetch: f.fetch });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <OpenCloudCmsProvider client={client} initialCustomer={alice} actions={[defineActionClient('ping', { onError: () => {} })]}>{children}</OpenCloudCmsProvider>
    );
    const { result } = renderHook(() => useAction('ping'), { wrapper });
    await act(async () => {
      const r = await result.current.run();
      expect(r.ok).toBe(false);
    });
    expect(result.current.error?.code).toBe('out_of_stock');
    expect(result.current.pending).toBe(false);
  });

  it('useActionRunner is the provider runner; sign-out refreshes the customer', async () => {
    const f = fakeFetch(() => json(200, { ok: true, result: null }));
    const client = createClient({ fetch: f.fetch });
    const wrapper = ({ children }: { children: React.ReactNode }) => <OpenCloudCmsProvider client={client}>{children}</OpenCloudCmsProvider>;
    const { result } = renderHook(() => ({ runner: useActionRunner(), cust: useCustomer() }), { wrapper });
    expect(result.current.runner).toBeInstanceOf(ActionRunner);
    await waitFor(() => expect(result.current.cust.customer).toEqual(alice));
    await act(async () => {
      await result.current.runner.run(null, { name: 'sign-out', params: {} });
    });
    expect(result.current.cust.customer).toBeNull();
    expect(location.assign).toHaveBeenCalledWith('/');
  });

  it('auth gate waits for the provider customer (signed out → sign-in path)', async () => {
    const f = fakeFetch(() => json(200, { ok: true, result: null }));
    const client = createClient({ fetch: f.fetch });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <OpenCloudCmsProvider client={client} initialCustomer={null} signInPath="/login">{children}</OpenCloudCmsProvider>
    );
    vi.stubGlobal('location', { assign: vi.fn(), pathname: '/p', search: '', origin: 'https://shop.test', href: 'https://shop.test/p' });
    const fetchManifest = { actions: [{ name: 'ping', params: [], requireCustomer: true }] };
    vi.spyOn(client.actions, 'manifest').mockResolvedValue(fetchManifest);
    const { result } = renderHook(() => useActionRunner(), { wrapper });
    await act(async () => {
      await result.current.run(null, { name: 'ping', params: {} });
    });
    expect(location.assign).toHaveBeenCalledWith('/login?returnTo=%2Fp');
    expect(f.urls.filter((u) => u.startsWith('POST'))).toHaveLength(0);
  });

  it('hooks throw outside the provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useAction('ping'))).toThrow(/OpenCloudCmsProvider is missing/);
  });
});
