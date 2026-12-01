'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Customer } from '../core/auth.js';
import { createClient } from '../core/client.js';
import type { Client } from '../core/types.js';

/** A browser-side action handler definition (filled in with the action runner). */
export interface ActionClientDefinition {
  name: string;
  [key: string]: unknown;
}

export interface OpenCloudCmsProviderProps {
  client?: Client;
  actions?: ActionClientDefinition[];
  /** Where the action runner sends signed-out customers. Default `/account/login`. */
  signInPath?: string;
  /** Server-fetched customer (or `null` when signed out): no client-side `me()` call is made. */
  initialCustomer?: Customer | null;
  children?: ReactNode;
}

interface Ctx {
  client: Client;
  actions: ActionClientDefinition[];
  signInPath: string;
  customer: Customer | null;
  loading: boolean;
  refresh(): Promise<void>;
}

const OpenCloudCmsContext = createContext<Ctx | null>(null);

export function OpenCloudCmsProvider(props: OpenCloudCmsProviderProps) {
  const { children, initialCustomer } = props;
  const clientRef = useRef<Client | null>(null);
  const client = props.client ?? (clientRef.current ??= createClient());
  const hasInitial = initialCustomer !== undefined;
  const [customer, setCustomer] = useState<Customer | null>(hasInitial ? initialCustomer : null);
  const [loading, setLoading] = useState(!hasInitial);
  const started = useRef(false);
  const live = useRef(true);

  const refresh = useCallback(async () => {
    const next = await client.auth.me();
    if (live.current) {
      setCustomer(next);
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    live.current = true;
    if (!hasInitial && !started.current) {
      started.current = true; // one me() per provider mount, shared by every consumer
      refresh().catch(() => {
        if (live.current) setLoading(false);
      });
    }
    return () => {
      live.current = false;
    };
  }, [hasInitial, refresh]);

  const actions = props.actions;
  const signInPath = props.signInPath ?? '/account/login';
  const value = useMemo<Ctx>(
    () => ({ client, actions: actions ?? [], signInPath, customer, loading, refresh }),
    [client, actions, signInPath, customer, loading, refresh],
  );
  return <OpenCloudCmsContext.Provider value={value}>{children}</OpenCloudCmsContext.Provider>;
}

function useCtx(): Ctx {
  const ctx = useContext(OpenCloudCmsContext);
  if (!ctx) throw new Error('OpenCloudCmsProvider is missing: wrap your app in <OpenCloudCmsProvider>');
  return ctx;
}

export function useClient(): Client {
  return useCtx().client;
}

export function useCustomer(): { customer: Customer | null; loading: boolean; refresh(): Promise<void> } {
  const { customer, loading, refresh } = useCtx();
  return { customer, loading, refresh };
}

export function useSignIn(): (returnTo?: string) => void {
  const { client } = useCtx();
  return useCallback((returnTo?: string) => client.auth.signIn(returnTo), [client]);
}

export function useSignOut(): () => Promise<void> {
  const { client, refresh } = useCtx();
  return useCallback(async () => {
    const out = await client.auth.signOut({ navigate: false });
    await refresh();
    client.auth.followRedirect(out);
  }, [client, refresh]);
}
