'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ActionRunner, type ActionRunResult, type UiAdapter } from '../actions/runner.js';
import type { ActionClientDefinition, ActionRequest } from '../core/actions.js';
import type { Customer } from '../core/auth.js';
import { createClient } from '../core/client.js';
import type { ApiError } from '../core/errors.js';
import type { Client } from '../core/types.js';

export type { ActionClientDefinition } from '../core/actions.js';

export interface OpenCloudCmsProviderProps {
  client?: Client;
  /** Browser halves of page actions (`defineActionClient`). Pass a module-level array (a new array re-creates the runner). */
  actions?: ActionClientDefinition[];
  /** Toast / confirm / overlay / navigation handlers for the action runner; defaults are minimal (see `UiAdapter`). */
  ui?: UiAdapter;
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
  runner: ActionRunner;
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
  // For the action runner's auth gate: the last known customer, and the me() in flight.
  const known = useRef<{ loaded: boolean; customer: Customer | null }>({ loaded: hasInitial, customer: initialCustomer ?? null });
  const inflight = useRef<Promise<void> | null>(null);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    const p = (async () => {
      const next = await client.auth.me();
      if (mine === seq.current) known.current = { loaded: true, customer: next };
      if (live.current && mine === seq.current) {
        setCustomer(next);
        setLoading(false);
      }
    })();
    inflight.current = p;
    return p;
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
  const ui = props.ui;
  const signInPath = props.signInPath ?? '/account/login';
  const stable = useMemo<StableCtx>(() => {
    const list = actions ?? [];
    const runner = new ActionRunner({
      client,
      actions: list,
      signInPath,
      ui: ui ?? {},
      // Same state as useCustomer: waits for the mount-time me() (or starts one); throws when it is unknown.
      async getCustomer() {
        if (!known.current.loaded) await (inflight.current ?? refresh());
        if (!known.current.loaded) throw new Error('customer unknown');
        return known.current.customer;
      },
      onAuthChange: () => refresh(),
    });
    return { client, actions: list, signInPath, runner };
  }, [client, actions, signInPath, ui, refresh]);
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

/** The provider's action runner (used by `core/blocks` triggers). */
export function useActionRunner(): ActionRunner {
  return useStable().runner;
}

export interface UseActionState {
  run(req?: Partial<Omit<ActionRequest, 'name'>>): Promise<ActionRunResult>;
  pending: boolean;
  error: ApiError | null;
  result: unknown;
}

/** Runs action `name` from your own components: same lifecycle, client hooks and events as page triggers. */
export function useAction(name: string): UseActionState {
  const runner = useActionRunner();
  const [state, setState] = useState<{ count: number; error: ApiError | null; result: unknown }>({ count: 0, error: null, result: undefined });
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const run = useCallback(
    async (req: Partial<Omit<ActionRequest, 'name'>> = {}) => {
      setState((s) => ({ ...s, count: s.count + 1 }));
      let out: ActionRunResult = { ok: false };
      try {
        out = await runner.run(null, { id: req.id, name, params: req.params ?? {}, input: req.input, page: req.page });
      } finally {
        if (live.current) {
          setState((s) => ({
            count: s.count - 1,
            error: out.ok ? null : out.error ?? null,
            result: out.ok ? out.result : s.result,
          }));
        }
      }
      return out;
    },
    [runner, name],
  );
  return { run, pending: state.count > 0, error: state.error, result: state.result };
}
