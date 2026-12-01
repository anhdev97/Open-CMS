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

function paramTypeIssue(p: ManifestParam, v: unknown): string | undefined {
  switch (p.kind) {
    case 'number': return typeof v === 'number' && Number.isFinite(v) ? undefined : 'must be a number';
    case 'boolean': return typeof v === 'boolean' ? undefined : 'must be a boolean';
    case 'select': return typeof v === 'string' && p.options.includes(v) ? undefined : `must be one of ${p.options.join(', ')}`;
    case 'overlay': return typeof v === 'string' && OVERLAY_NAME_RE.test(v) ? undefined : 'must be an overlay name';
    default: return typeof v === 'string' ? undefined : 'must be a string';
  }
}

export function validateButtonAction(v: unknown, path: (string | number)[], manifest?: ActionManifest): ComposedIssue[] {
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
          if (pv === undefined || pv === null) {
            if (p.required) add([...path, 'params', p.name], `${p.name} is required`);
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
