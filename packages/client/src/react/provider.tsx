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

interface StableCtx {
  client: Client;
  actions: ActionClientDefinition[];
  signInPath: string;
}
interface CustomerCtx {
  customer: Customer | null;
  loading: boolean;
  refresh(): Promise<void>;
}

const StableContext = createContext<StableCtx | null>(null);
const CustomerContext = createContext<CustomerCtx | null>(null);

export function OpenCloudCmsProvider(props: OpenCloudCmsProviderProps) {
  const { children, initialCustomer } = props;
  const clientRef = useRef<Client | null>(null);
  const client = props.client ?? (clientRef.current ??= createClient());
  const hasInitial = initialCustomer !== undefined;
  const [customer, setCustomer] = useState<Customer | null>(hasInitial ? initialCustomer : null);
  const [loading, setLoading] = useState(!hasInitial);
  const started = useRef(false);
  const live = useRef(true);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    const next = await client.auth.me();
    if (live.current && mine === seq.current) {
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
  const stable = useMemo<StableCtx>(() => ({ client, actions: actions ?? [], signInPath }), [client, actions, signInPath]);
  const cust = useMemo<CustomerCtx>(() => ({ customer, loading, refresh }), [customer, loading, refresh]);
  return (
    <StableContext.Provider value={stable}>
      <CustomerContext.Provider value={cust}>{children}</CustomerContext.Provider>
    </StableContext.Provider>
  );
}

const MISSING = 'OpenCloudCmsProvider is missing: wrap your app in <OpenCloudCmsProvider>';

function useStable(): StableCtx {
  const ctx = useContext(StableContext);
  if (!ctx) throw new Error(MISSING);
  return ctx;
}

function useCustomerCtx(): CustomerCtx {
  const ctx = useContext(CustomerContext);
  if (!ctx) throw new Error(MISSING);
  return ctx;
}

export function useClient(): Client {
  return useStable().client;
}

export function useCustomer(): { customer: Customer | null; loading: boolean; refresh(): Promise<void> } {
  return useCustomerCtx();
}

export function useSignIn(): (returnTo?: string) => void {
  const { client } = useStable();
  return useCallback((returnTo?: string) => client.auth.signIn(returnTo), [client]);
}

export function useSignOut(): () => Promise<void> {
  const { client } = useStable();
  const { refresh } = useCustomerCtx();
  return useCallback(async () => {
    const out = await client.auth.signOut({ navigate: false });
    try {
      await refresh();
    } finally {
      client.auth.followRedirect(out);
    }
  }, [client, refresh]);
}
