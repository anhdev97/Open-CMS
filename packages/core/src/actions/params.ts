import { OVERLAY_NAME_RE, type LocalizedText } from '@opencloudcms/schema';

/**
 * Param kinds of a page action (`p.*`): the values an admin fills in the builder. They are stored in the page and sent
 * by the browser, so the server re-validates every one as untrusted input before `run` sees it.
 */

interface BaseOpts {
  /** Default false: an absent value reaches `run` as `undefined` (or the param's `default`). */
  required?: boolean;
  /** Field label in the builder. Default: the param name. */
  label?: LocalizedText;
}

export interface TextParam extends BaseOpts { kind: 'text'; max: number }
export interface NumberParam extends BaseOpts { kind: 'number'; min?: number; max?: number; default?: number }
export interface BooleanParam extends BaseOpts { kind: 'boolean'; default?: boolean }
export interface SelectParam extends BaseOpts { kind: 'select'; options: readonly string[] }
export interface EntryRefParam extends BaseOpts { kind: 'entryRef'; apiId: string }
export interface OverlayParam extends BaseOpts { kind: 'overlay' }
export interface UrlParam extends BaseOpts { kind: 'url' }

export type ParamSpec = TextParam | NumberParam | BooleanParam | SelectParam | EntryRefParam | OverlayParam | UrlParam;
export type ParamsShape = Record<string, ParamSpec>;

type ValueOf<S extends ParamSpec> = S extends NumberParam
  ? number
  : S extends BooleanParam
    ? boolean
    : S extends SelectParam
      ? S['options'][number]
      : string;

type IsPresent<S extends ParamSpec> = S extends { required: true }
  ? true
  : S extends { default: number | boolean }
    ? true
    : false;

/** What `run` receives for a params shape: required params (or params with a default) are always set. */
export type ParamValues<P extends ParamsShape | undefined> = P extends ParamsShape
  ? { [K in keyof P as IsPresent<P[K]> extends true ? K : never]: ValueOf<P[K]> } & {
      [K in keyof P as IsPresent<P[K]> extends true ? never : K]?: ValueOf<P[K]>;
    }
  : Record<string, never>;

/** Manifest form of a param (no functions, nothing secret). */
export type ParamDescriptor = { name: string; required: boolean; label?: LocalizedText } & (
  | { kind: 'text'; max: number }
  | { kind: 'number'; min?: number; max?: number; default?: number }
  | { kind: 'boolean'; default?: boolean }
  | { kind: 'select'; options: string[] }
  | { kind: 'entryRef'; apiId: string }
  | { kind: 'overlay' }
  | { kind: 'url' }
);

/** Default `p.text` length cap when none is given. */
export const TEXT_PARAM_MAX = 1000;
const API_ID_RE = /^[a-z][a-z0-9_]*$/;

const finite = (n: unknown, what: string): number | undefined => {
  if (n === undefined) return undefined;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`${what} must be a finite number`);
  return n;
};

type Req<O> = O extends { required: true } ? { required: true } : {};
type Def<O, T> = O extends { default: T } ? { default: T } : {};

export const p = {
  text<O extends BaseOpts & { max?: number }>(opts?: O): TextParam & Req<O> {
    const max = finite(opts?.max, 'p.text max') ?? TEXT_PARAM_MAX;
    if (max < 1) throw new Error('p.text max must be at least 1');
    return { ...opts, kind: 'text', max } as TextParam & Req<O>;
  },
  number<O extends BaseOpts & { min?: number; max?: number; default?: number }>(opts?: O): NumberParam & Req<O> & Def<O, number> {
    const min = finite(opts?.min, 'p.number min');
    const max = finite(opts?.max, 'p.number max');
    const dflt = finite(opts?.default, 'p.number default');
    if (min !== undefined && max !== undefined && min > max) throw new Error('p.number min must not exceed max');
    if (dflt !== undefined && ((min !== undefined && dflt < min) || (max !== undefined && dflt > max))) {
      throw new Error('p.number default must lie within min..max');
    }
    return { ...opts, kind: 'number' } as NumberParam & Req<O> & Def<O, number>;
  },
  boolean<O extends BaseOpts & { default?: boolean }>(opts?: O): BooleanParam & Req<O> & Def<O, boolean> {
    if (opts?.default !== undefined && typeof opts.default !== 'boolean') throw new Error('p.boolean default must be a boolean');
    return { ...opts, kind: 'boolean' } as BooleanParam & Req<O> & Def<O, boolean>;
  },
  select<const T extends readonly string[], O extends BaseOpts>(options: T, opts?: O): SelectParam & { options: T } & Req<O> {
    if (!Array.isArray(options) || !options.length || options.some((o) => typeof o !== 'string')) {
      throw new Error('p.select needs a non-empty list of strings');
    }
    return { ...opts, kind: 'select', options: [...options] as unknown as T } as SelectParam & { options: T } & Req<O>;
  },
  /** The id (UUID) of a published entry of `apiId`; checked against the database on every call. */
  entryRef<O extends BaseOpts>(apiId: string, opts?: O): EntryRefParam & Req<O> {
    if (typeof apiId !== 'string' || !API_ID_RE.test(apiId)) throw new Error(`p.entryRef: invalid apiId "${String(apiId)}"`);
    return { ...opts, kind: 'entryRef', apiId } as EntryRefParam & Req<O>;
  },
  /** An overlay (region) name of the page. */
  overlay<O extends BaseOpts>(opts?: O): OverlayParam & Req<O> {
    return { ...opts, kind: 'overlay' } as OverlayParam & Req<O>;
  },
  /** A same-site path (`/…`, never `//` or `\`) or an `https:` URL. */
  url<O extends BaseOpts>(opts?: O): UrlParam & Req<O> {
    return { ...opts, kind: 'url' } as UrlParam & Req<O>;
  },
};

export function describeParam(name: string, s: ParamSpec): ParamDescriptor {
  const base = { name, required: s.required === true, ...(s.label ? { label: s.label } : {}) };
  switch (s.kind) {
    case 'text':
      return { ...base, kind: 'text', max: s.max };
    case 'number':
      return {
        ...base, kind: 'number',
        ...(s.min !== undefined ? { min: s.min } : {}),
        ...(s.max !== undefined ? { max: s.max } : {}),
        ...(s.default !== undefined ? { default: s.default } : {}),
      };
    case 'boolean':
      return { ...base, kind: 'boolean', ...(s.default !== undefined ? { default: s.default } : {}) };
    case 'select':
      return { ...base, kind: 'select', options: [...s.options] };
    case 'entryRef':
      return { ...base, kind: 'entryRef', apiId: s.apiId };
    case 'overlay':
      return { ...base, kind: 'overlay' };
    case 'url':
      return { ...base, kind: 'url' };
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/** Same-site path (same rule as `sanitizeCustomerReturnTo`) or an absolute `https:` URL. */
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

export interface ParamIssue {
  path: (string | number)[];
  message: string;
}

/**
 * Shape check of one param value (everything but the entryRef database lookup). Returns the value `run` gets,
 * `undefined` for an absent optional one, or an error message.
 */
export function checkParam(s: ParamSpec, raw: unknown): { ok: true; value: unknown } | { ok: false; message: string } {
  const absent = raw === undefined || raw === null || raw === '';
  if (absent) {
    if (s.kind === 'number' && s.default !== undefined) return { ok: true, value: s.default };
    if (s.kind === 'boolean' && s.default !== undefined) return { ok: true, value: s.default };
    return s.required ? { ok: false, message: 'Required' } : { ok: true, value: undefined };
  }
  switch (s.kind) {
    case 'text':
      if (typeof raw !== 'string') return { ok: false, message: 'Expected text' };
      if (raw.length > s.max) return { ok: false, message: `At most ${s.max} characters` };
      return { ok: true, value: raw };
    case 'number':
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, message: 'Expected a number' };
      if (s.min !== undefined && raw < s.min) return { ok: false, message: `At least ${s.min}` };
      if (s.max !== undefined && raw > s.max) return { ok: false, message: `At most ${s.max}` };
      return { ok: true, value: raw };
    case 'boolean':
      return typeof raw === 'boolean' ? { ok: true, value: raw } : { ok: false, message: 'Expected true or false' };
    case 'select':
      return typeof raw === 'string' && s.options.includes(raw) ? { ok: true, value: raw } : { ok: false, message: 'Not one of the options' };
    case 'entryRef':
      return isUuid(raw) ? { ok: true, value: raw.toLowerCase() } : { ok: false, message: 'Expected an entry id' };
    case 'overlay':
      return typeof raw === 'string' && OVERLAY_NAME_RE.test(raw) ? { ok: true, value: raw } : { ok: false, message: 'Invalid overlay name' };
    case 'url':
      return typeof raw === 'string' && isSafeUrlParam(raw) ? { ok: true, value: raw } : { ok: false, message: 'Expected a path or an https URL' };
  }
}
