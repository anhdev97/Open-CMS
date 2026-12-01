import type { ApiError } from './errors.js';
import type { ApiIssue, Client } from './types.js';

/** A page action call as the runner builds it (page-actions goal 8 step 2). `id` is a fresh UUID per trigger. */
export interface ActionRequest {
  id: string;
  name: string;
  params: Record<string, unknown>;
  input?: Record<string, unknown>;
  page?: { documentId: string; locale: string };
}

/**
 * `GET /api/actions/manifest`. Structurally compatible with `ActionManifest` of `@opencloudcms/schema` (copied: the
 * SDK has no schema dependency). Param descriptors are kept loose: the runner only reads `name` and `requireCustomer`.
 */
export interface ActionManifest {
  actions: {
    name: string;
    label?: unknown;
    params: ({ name: string; kind: string; required: boolean } & Record<string, unknown>)[];
    hasInput?: boolean;
    requireCustomer?: boolean;
    previewSafe?: boolean;
  }[];
}

export interface RunActionOptions {
  params?: Record<string, unknown>;
  input?: Record<string, unknown>;
  page?: { documentId: string; locale: string };
  /** Default: a new UUID. Pass the same id to retry one logical call (the server sees it as `ctx.requestId`). */
  id?: string;
}

export interface ActionsClient {
  /** `POST /api/actions/:name` → the action's `result`. Throws `ApiError` on any error answer. */
  run<T = unknown>(name: string, o?: RunActionOptions): Promise<T>;
  /** The public action manifest, cached 60 s per client. */
  manifest(): Promise<ActionManifest>;
}

/** What hooks and the runner's default behaviour use to act on the page. */
export interface ActionUi {
  /** Same-site navigation: a local path, or an absolute URL on this origin; anything else goes to `/`. */
  navigate(path: string): void;
  toast(message: string, tone?: 'success' | 'error' | 'info'): void;
  confirm(message: string): Promise<boolean>;
  openOverlay(name: string): void;
  closeOverlay(name?: string): void;
  /** Resets the triggering form (and clears its field errors); no-op for buttons. */
  resetForm(): void;
  /** Reloads the page data (default: `location.reload()`; a Next app can pass `router.refresh`). */
  refresh(): void;
  /** Shows `['input', <name>]` issues next to the matching controls of the triggering form; clears earlier ones. */
  setFieldErrors(issues: ApiIssue[]): void;
  /** Runs what would have run without the hook (in `onSuccess`: the success default; in `onError`: the error default). */
  defaultBehaviour(): void;
}

export interface ActionClientHooks<R = any> {
  /** Change the request (return it) or cancel (return `false`). Returning nothing keeps it. */
  beforeRun?(req: ActionRequest, ui: ActionUi): ActionRequest | false | void | Promise<ActionRequest | false | void>;
  /** Replaces the default success behaviour. */
  onSuccess?(result: R, ui: ActionUi): void | Promise<void>;
  /** Replaces the default error behaviour (call `ui.defaultBehaviour()` to keep it). */
  onError?(err: ApiError, ui: ActionUi): void | Promise<void>;
}

/** The browser half of an action, mounted with `<OpenCloudCmsProvider actions={[...]}>`. */
export interface ActionClientDefinition {
  readonly name: string;
  readonly hooks: ActionClientHooks;
}

export function defineActionClient<R = any>(name: string, hooks: ActionClientHooks<R>): ActionClientDefinition {
  if (typeof name !== 'string' || !name) throw new TypeError('defineActionClient: name is required');
  return Object.freeze({ name, hooks: Object.freeze({ ...hooks }) as ActionClientHooks });
}

const hex = (b: number) => b.toString(16).padStart(2, '0');

/** RFC 4122 v4. `crypto.randomUUID` exists only in secure contexts, so fall back to `getRandomValues`. */
export function newRequestId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  if (typeof c?.getRandomValues === 'function') c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, hex).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const MANIFEST_TTL_MS = 60_000;

export function createActions(client: Client): ActionsClient {
  let cached: { at: number; value: Promise<ActionManifest> } | null = null;
  return {
    async run<T>(name: string, o: RunActionOptions = {}): Promise<T> {
      const body: Record<string, unknown> = { id: o.id ?? newRequestId(), params: o.params ?? {} };
      if (o.input !== undefined) body.input = o.input;
      if (o.page) body.page = o.page;
      const res = await client.request<{ ok: true; result: T }>('POST', `/api/actions/${encodeURIComponent(name)}`, { body });
      return res?.result as T;
    },
    manifest() {
      const now = Date.now();
      if (cached && now - cached.at < MANIFEST_TTL_MS) return cached.value;
      const value = client.request<ActionManifest>('GET', '/api/actions/manifest');
      const entry = { at: now, value };
      cached = entry;
      // A failed fetch is not cached.
      value.catch(() => {
        if (cached === entry) cached = null;
      });
      return value;
    },
  };
}
