// Button actions and the name patterns they target. Must not import from `node:*`.
import type { ComposedIssue } from './composed-block';

/** Region, overlay and overlay-action target names. */
export const OVERLAY_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** `anchorId` prop values and scroll-action targets (an element id on the page). */
export const ANCHOR_ID_RE = /^[A-Za-z][\w-]{0,63}$/;

export type ButtonAction =
  | { type: 'overlay'; op: 'open' | 'close' | 'toggle'; target?: string }
  | { type: 'scroll'; target: string }
  | { type: 'run'; name: string; params?: Record<string, string | number | boolean | null> };

/** Server action names (same pattern the core registry enforces). */
export const ACTION_NAME_RE = /^[a-z][a-z0-9-]{1,47}$/;
/** Built-in client-side actions: valid `run` names, never in the server manifest, take no params. */
export const BUILTIN_ACTIONS: readonly string[] = ['sign-in', 'sign-out', 'navigate-back'];

/**
 * Manifest of server actions (`GET /api/actions/manifest`). Structurally compatible with core's `ParamDescriptor`;
 * defined here because schema must not import core.
 */
export type ManifestParam = { name: string; required: boolean; label?: unknown } & (
  | { kind: 'text'; max?: number }
  | { kind: 'number'; min?: number; max?: number; default?: number }
  | { kind: 'boolean'; default?: boolean }
  | { kind: 'select'; options: string[] }
  | { kind: 'entryRef'; apiId: string }
  | { kind: 'overlay' }
  | { kind: 'url' }
);
export type ActionManifest = {
  actions: { name: string; label?: unknown; params: ManifestParam[]; hasInput?: boolean; requireCustomer?: boolean; previewSafe?: boolean }[];
};

const OPS = ['open', 'close', 'toggle'];

/**
 * Stored value of an `entryRef` param bound to the current entry (the block's entry or the CollectionList item where
 * the trigger sits, or a detail template's entry): replaced by that entry's `documentId` at render
 * (`resolveActionEntry`), so the browser always sends an id.
 */
export const CURRENT_ENTRY = '@entry';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** `p.url` rule (same as core `isSafeUrlParam`): a same-site path (no `//`, `\`, control characters) or an `https:` URL. */
export function isSafeUrlParam(v: string): boolean {
  if (CONTROL_RE.test(v) || v.length > 2048) return false;
  if (v.startsWith('/')) return !v.startsWith('//') && !v.includes('\\');
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !!u.hostname && !v.includes('\\');
  } catch {
    return false;
  }
}

function paramTypeIssue(p: ManifestParam, v: unknown): string | undefined {
  switch (p.kind) {
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'must be a number';
      if (p.min !== undefined && v < p.min) return `must be at least ${p.min}`;
      if (p.max !== undefined && v > p.max) return `must be at most ${p.max}`;
      return undefined;
    case 'boolean': return typeof v === 'boolean' ? undefined : 'must be a boolean';
    case 'select': return typeof v === 'string' && p.options.includes(v) ? undefined : `must be one of ${p.options.join(', ')}`;
    case 'overlay': return typeof v === 'string' && OVERLAY_NAME_RE.test(v) ? undefined : 'must be an overlay name';
    case 'entryRef': return v === CURRENT_ENTRY || (typeof v === 'string' && UUID_RE.test(v)) ? undefined : 'must be an entry id';
    case 'url': return typeof v === 'string' && isSafeUrlParam(v) ? undefined : 'must be a path or an https URL';
    case 'text':
      if (typeof v !== 'string') return 'must be a string';
      return p.max !== undefined && v.length > p.max ? `must be at most ${p.max} characters` : undefined;
    default: return typeof v === 'string' ? undefined : 'must be a string';
  }
}

/**
 * `action` with its `CURRENT_ENTRY` params replaced by `entryId` (dropped when there is none, so the server reports a
 * required one). Other actions, and run actions without the binding, are returned as they are.
 */
export function resolveActionEntry<A extends ButtonAction | undefined | null>(action: A, entryId: string | null | undefined): A {
  if (!action || action.type !== 'run' || !action.params) return action;
  if (!Object.values(action.params).includes(CURRENT_ENTRY)) return action;
  const params: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(action.params)) {
    if (v !== CURRENT_ENTRY) params[k] = v;
    else if (entryId) params[k] = entryId;
  }
  return { ...action, params } as A;
}

export interface ButtonActionCheck {
  /**
   * Where the trigger sits, when known: the content type of its current entry (`null`: none). A `CURRENT_ENTRY`
   * param is then valid only for an `entryRef` of that type. Absent: not checked.
   */
  entry?: { apiId: string | null };
  /** Leave out missing required params (a composed block's save: they are reported where it runs). */
  skipRequired?: boolean;
}

export function validateButtonAction(v: unknown, path: (string | number)[], manifest?: ActionManifest, check: ButtonActionCheck = {}): ComposedIssue[] {
  const issues: ComposedIssue[] = [];
  const add = (p: (string | number)[], message: string) => issues.push({ path: p, message });
  if (!v || typeof v !== 'object' || Array.isArray(v)) return [{ path, message: 'action must be an object' }];
  const a = v as Record<string, unknown>;
  if (a.type === 'overlay') {
    if (typeof a.op !== 'string' || !OPS.includes(a.op)) add([...path, 'op'], `op must be one of ${OPS.join(', ')}`);
    if (a.target === undefined) {
      if (a.op === 'open' || a.op === 'toggle') add([...path, 'target'], `${a.op} requires a target overlay name`);
    } else if (typeof a.target !== 'string' || !OVERLAY_NAME_RE.test(a.target)) {
      add([...path, 'target'], 'target must match ^[a-z][a-z0-9-]{0,31}$');
    }
  } else if (a.type === 'scroll') {
    if (typeof a.target !== 'string' || !ANCHOR_ID_RE.test(a.target)) add([...path, 'target'], 'target must match ^[A-Za-z][\\w-]{0,63}$');
  } else if (a.type === 'run') {
    const nameOk = typeof a.name === 'string' && ACTION_NAME_RE.test(a.name);
    if (!nameOk) add([...path, 'name'], 'name must match ^[a-z][a-z0-9-]{1,47}$');
    const params = a.params;
    let flat = true;
    if (params !== undefined) {
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        add([...path, 'params'], 'params must be an object');
        flat = false;
      } else {
        for (const [k, pv] of Object.entries(params)) {
          if (pv !== null && typeof pv !== 'string' && typeof pv !== 'number' && typeof pv !== 'boolean') {
            add([...path, 'params', k], 'param values must be strings, numbers, booleans or null');
            flat = false;
          }
        }
      }
    }
    if (manifest && nameOk && flat) {
      const name = a.name as string;
      const given = (params ?? {}) as Record<string, unknown>;
      const def = manifest.actions.find((x) => x.name === name);
      if (def) {
        for (const p of def.params) {
          const pv = given[p.name];
          if (pv === undefined || pv === null || pv === '') {
            if (p.required && !check.skipRequired) add([...path, 'params', p.name], `${p.name} is required`);
          } else if (pv === CURRENT_ENTRY && p.kind === 'entryRef' && check.entry && check.entry.apiId !== p.apiId) {
            add([...path, 'params', p.name], `${p.name}: no current ${p.apiId} entry here`);
          } else {
            const m = paramTypeIssue(p, pv);
            if (m) add([...path, 'params', p.name], `${p.name} ${m}`);
          }
        }
        for (const k of Object.keys(given)) if (!def.params.some((p) => p.name === k)) add([...path, 'params', k], `unknown param "${k}"`);
      } else if (BUILTIN_ACTIONS.includes(name)) {
        for (const k of Object.keys(given)) add([...path, 'params', k], `${name} takes no params`);
      } else {
        add([...path, 'name'], 'unknown_action');
      }
    }
  } else {
    add([...path, 'type'], "type must be 'overlay', 'scroll' or 'run'");
  }
  return issues;
}
