// The browser half of page actions (page-actions goals 7–9): one runner for buttons, forms and `useAction`.
// No React here: `core/blocks` triggers and the provider's hooks both delegate to an `ActionRunner`.
import { safeRedirectTarget, type Customer } from '../core/auth.js';
import { ApiError, errorMessage, isApiError } from '../core/errors.js';
import { newRequestId, type ActionClientDefinition, type ActionClientHooks, type ActionRequest, type ActionUi } from '../core/actions.js';
import type { ApiIssue, Client } from '../core/types.js';
import { safeReturnTo } from '../core/utils.js';

/** DOM event dispatched (bubbling) on the trigger for every phase; on `document` for runs without a trigger. */
export const ACTION_EVENT = 'opencloudcms:action';
export type ActionPhase = 'trigger' | 'pending' | 'success' | 'error' | 'settled';
export interface ActionEventDetail {
  name: string;
  phase: ActionPhase;
  ok?: boolean;
  code?: string;
}

/** Page-level UI the runner uses. Every member is optional: a minimal default is used for each missing one. */
export interface UiAdapter {
  /** Default: a DOM toast (`.ocms-toasts > .ocms-toast[data-tone]`), themeable with CSS. */
  toast?(message: string, tone?: 'success' | 'error' | 'info'): void;
  /** Default: `window.confirm`. */
  confirm?(message: string): boolean | Promise<boolean>;
  /** Default: no-op (`core/blocks` registers its overlay store with `runner.setUi`). */
  openOverlay?(name: string): void;
  closeOverlay?(name?: string): void;
  /** Receives an already-sanitized same-site target. Default: `location.assign`. */
  navigate?(path: string): void;
  /** Default: `location.reload()`. */
  refresh?(): void;
}

/** `actions` and `ui` are read on every run (the provider passes getters over refs, so new props apply at once). */
export interface ActionRunnerOptions {
  client: Client;
  actions: ActionClientDefinition[];
  /** Storefront sign-in page; signed-out customers go to `<signInPath>?returnTo=<current path>`. */
  signInPath: string;
  ui: UiAdapter;
  /** The signed-in customer, `null` when signed out. A throw means "unknown": the server decides (it answers 401). */
  getCustomer(): Promise<Customer | null>;
  /** Called after the built-in `sign-out` ends the session (the provider refreshes its customer). */
  onAuthChange(): void | Promise<void>;
}

export type ActionRunInput = Omit<ActionRequest, 'id'> & {
  id?: string;
  form?: HTMLFormElement;
  /**
   * Draft preview (page-actions goal 11): only actions whose manifest entry sets `previewSafe` (and the client-only
   * built-ins `sign-in`, `navigate-back`) run; any other shows a toast and sends nothing. Never sent to the server.
   */
  preview?: boolean;
};
export interface ActionRunResult {
  ok: boolean;
  result?: unknown;
  error?: ApiError;
}

export const BUILTIN_ACTIONS: readonly string[] = ['sign-in', 'sign-out', 'navigate-back'];
const BUILTIN = new Set(BUILTIN_ACTIONS);

/** Triggers with a run in flight, shared by every runner: a double click or double submit is ignored. */
const busy = new WeakSet<object>();

const SUCCESS_TEXT = { 'en-US': 'Sent successfully.', 'vi-VN': 'Đã gửi thành công.' } as const;
const PREVIEW_TEXT = { 'en-US': 'Actions are disabled in preview', 'vi-VN': 'Hành động bị tắt khi xem trước' } as const;
/** Built-ins that only navigate in the browser: harmless in a draft preview. */
const PREVIEW_SAFE_BUILTINS = new Set(['sign-in', 'navigate-back']);
const isVi = (locale: string | undefined) => !!locale && /^vi(\b|[-_])/i.test(locale);

const hasDom = () => typeof document !== 'undefined' && !!document;
const currentPath = (): string =>
  typeof location !== 'undefined' && location ? `${location.pathname}${location.search ?? ''}` : '/';

export class ActionRunner {
  private readonly o: ActionRunnerOptions;
  private overrides: Partial<UiAdapter>[] = [];
  /** Holders of runner-level draft preview (`setPreview`): preview is on while any holds it. */
  private readonly previewHolders = new Set<object>();

  constructor(o: ActionRunnerOptions) {
    this.o = o;
  }

  /** Hooks of `name` from the current `actions` (the last definition wins). */
  private hooksOf(name: string): ActionClientHooks {
    const list = this.o.actions ?? [];
    for (let i = list.length - 1; i >= 0; i--) if (list[i]?.name === name) return list[i].hooks ?? {};
    return {};
  }

  /** Layer UI handlers over the constructor's adapter (e.g. the page's overlay store). Returns an undo. */
  setUi(ui: Partial<UiAdapter>): () => void {
    this.overrides = [...this.overrides, ui];
    return () => {
      this.overrides = this.overrides.filter((x) => x !== ui);
    };
  }

  /**
   * Runner-level draft preview (page-actions goal 11): while on, every run is a preview run, also `useAction` in custom
   * code that never passes `preview`. Held per `key` (default: the runner): on while any key holds it, idempotent per
   * key. Returns an undo that releases `key`. `core/blocks`' `ActionScope` holds it on a draft preview page.
   */
  setPreview(on: boolean, key: object = this): () => void {
    if (on) this.previewHolders.add(key);
    else this.previewHolders.delete(key);
    return () => {
      this.previewHolders.delete(key);
    };
  }

  isPreview(): boolean {
    return this.previewHolders.size > 0;
  }

  /** Runs the whole lifecycle (goal 8). Never throws; `{ ok: false }` without `error` means ignored or cancelled. */
  async run(trigger: HTMLElement | null, input: ActionRunInput): Promise<ActionRunResult> {
    if (trigger) {
      if (busy.has(trigger)) return { ok: false };
      busy.add(trigger);
    }
    const name = input.name;
    const target: EventTarget | null = trigger ?? (hasDom() ? document : null);
    const emit = (phase: ActionPhase, extra: Omit<ActionEventDetail, 'name' | 'phase'> = {}) => {
      if (!target || typeof CustomEvent !== 'function') return;
      const detail: ActionEventDetail = { name, phase, ...extra };
      target.dispatchEvent(new CustomEvent<ActionEventDetail>(ACTION_EVENT, { bubbles: true, detail }));
    };
    const form = input.form ?? null;
    const ctx: RunCtx = { name, form, phase: 'before' };
    const ui = this.makeUi(ctx);
    const hooks = this.hooksOf(name);
    let outcome: ActionRunResult = { ok: false };
    let settled: Omit<ActionEventDetail, 'name' | 'phase'> = { ok: false };
    let restore: (() => void) | null = null;

    try {
      emit('trigger');
      if (form) clearFieldErrors(form);
      let req: ActionRequest = { id: input.id ?? newRequestId(), name, params: input.params ?? {} };
      if (input.input !== undefined) req.input = input.input;
      if (input.page) req.page = input.page;

      // Read before any await: a run started while the page is in preview stays a preview run.
      const preview = input.preview === true || this.isPreview();
      if (preview && !(await this.previewSafe(name))) {
        ui.toast(isVi(this.o.client.options.locale) ? PREVIEW_TEXT['vi-VN'] : PREVIEW_TEXT['en-US'], 'info');
        settled = { ok: false, code: 'preview_disabled' };
        return outcome;
      }

      if (!BUILTIN.has(name) && (await this.signedOutButRequired(name))) {
        this.toSignIn();
        const error = new ApiError(401, 'unauthenticated', 'Sign in to continue');
        outcome = { ok: false, error };
        settled = { ok: false, code: error.code };
        return outcome;
      }

      if (hooks.beforeRun) {
        const next = await hooks.beforeRun(req, ui);
        if (next === false) {
          settled = { ok: false, code: 'cancelled' };
          return outcome;
        }
        if (next && typeof next === 'object') {
          req = { ...next, name, id: typeof next.id === 'string' && next.id ? next.id : req.id, params: next.params ?? {} };
        }
      }

      restore = markPending(trigger, form);
      emit('pending');
      let result: unknown;
      let error: ApiError | undefined;
      try {
        result = await this.execute(req);
      } catch (e) {
        error = isApiError(e) ? e : new ApiError(0, 'action_failed', e instanceof Error ? e.message : String(e));
      }

      if (error) {
        outcome = { ok: false, error };
        settled = { ok: false, code: error.code };
        emit('error', settled);
        if (error.status === 401) {
          // Session expired between page load and click: sign in again, back to this page. No toast, no hook.
          this.toSignIn(error.details?.signIn);
          return outcome;
        }
        ctx.phase = 'error';
        ctx.error = error;
        await report(name, () => (hooks.onError ? hooks.onError(error, ui) : ui.defaultBehaviour()));
      } else {
        outcome = { ok: true, result };
        settled = { ok: true };
        emit('success', settled);
        ctx.phase = 'success';
        ctx.result = result;
        await report(name, () => (hooks.onSuccess ? hooks.onSuccess(result, ui) : ui.defaultBehaviour()));
      }
      return outcome;
    } catch (e) {
      // A throwing beforeRun (or anything unexpected before the call): logged, the run ends.
      console.error(`[opencloudcms] action "${name}" failed:`, e);
      const error = isApiError(e) ? e : new ApiError(0, 'action_failed', e instanceof Error ? e.message : String(e));
      outcome = { ok: false, error };
      settled = { ok: false, code: error.code };
      emit('error', settled);
      return outcome;
    } finally {
      restore?.();
      if (trigger) busy.delete(trigger);
      emit('settled', settled);
    }
  }

  private async execute(req: ActionRequest): Promise<unknown> {
    const { client } = this.o;
    switch (req.name) {
      case 'sign-in':
        client.auth.signIn(currentPath());
        return null;
      case 'sign-out': {
        const out = await client.auth.signOut({ navigate: false });
        await report('sign-out', () => this.o.onAuthChange());
        return out;
      }
      case 'navigate-back':
        if (typeof history !== 'undefined' && history) history.back();
        return null;
      default:
        return client.actions.run(req.name, { id: req.id, params: req.params, input: req.input, page: req.page });
    }
  }

  /** Draft preview: whether `name` may run for real. An unreadable manifest blocks it (fail closed). */
  private async previewSafe(name: string): Promise<boolean> {
    if (PREVIEW_SAFE_BUILTINS.has(name)) return true;
    if (BUILTIN.has(name)) return false;
    try {
      const m = await this.o.client.actions.manifest();
      return m?.actions?.find((a) => a.name === name)?.previewSafe === true;
    } catch {
      return false;
    }
  }

  /** True only when the manifest says `requireCustomer` and the customer is known to be signed out. */
  private async signedOutButRequired(name: string): Promise<boolean> {
    let required = false;
    try {
      const m = await this.o.client.actions.manifest();
      required = !!m?.actions?.find((a) => a.name === name)?.requireCustomer;
    } catch {
      return false; // manifest unavailable: the server's 401 still sends the customer to sign in
    }
    if (!required) return false;
    try {
      return (await this.o.getCustomer()) === null;
    } catch {
      return false;
    }
  }

  /**
   * The page's `sign-in` overlay when it has one (and an overlay handler), else `<path>?returnTo=<current path>` where
   * `path` is the server's `signIn` (its configured loginPath, from a 401) when it is a safe local path, else `signInPath`.
   */
  private toSignIn(serverPath?: unknown): void {
    const open = this.adapter('openOverlay');
    if (open && hasDom() && document.querySelector('dialog[data-ocms-overlay="sign-in"]')) {
      open('sign-in');
      return;
    }
    const fromServer = typeof serverPath === 'string' && serverPath && safeReturnTo(serverPath) === serverPath ? serverPath : '';
    const base = fromServer || this.o.signInPath || '/account/login';
    const sep = base.includes('?') ? '&' : '?';
    this.go(`${base}${sep}returnTo=${encodeURIComponent(safeReturnTo(currentPath()))}`);
  }

  /** The UiAdapter's `navigate`, else `location.assign`. `to` must already be safe. */
  private go(to: string): void {
    const nav = this.adapter('navigate');
    if (nav) nav(to);
    else if (typeof location !== 'undefined' && location) location.assign(to);
  }

  private adapter<K extends keyof UiAdapter>(key: K): UiAdapter[K] | undefined {
    for (let i = this.overrides.length - 1; i >= 0; i--) {
      const fn = this.overrides[i][key];
      if (fn) return fn;
    }
    return this.o.ui?.[key];
  }

  private makeUi(ctx: RunCtx): ActionUi {
    const { client } = this.o;
    const locale = client.options.locale;
    const ui: ActionUi = {
      navigate: (path) => this.go(safeRedirectTarget(path)),
      toast: (message, tone = 'info') => (this.adapter('toast') ?? domToast)(message, tone),
      confirm: async (message) => {
        const own = this.adapter('confirm');
        if (own) return !!(await own(message));
        return typeof window !== 'undefined' && typeof window.confirm === 'function' ? !!window.confirm(message) : false;
      },
      openOverlay: (n) => this.adapter('openOverlay')?.(n),
      closeOverlay: (n) => this.adapter('closeOverlay')?.(n),
      resetForm: () => {
        if (!ctx.form) return;
        ctx.form.reset();
        clearFieldErrors(ctx.form);
      },
      refresh: () => {
        const own = this.adapter('refresh');
        if (own) own();
        else if (typeof location !== 'undefined' && location) location.reload();
      },
      setFieldErrors: (issues) => {
        if (ctx.form) setFieldErrors(ctx.form, issues);
      },
      defaultBehaviour: () => {
        if (ctx.phase === 'success') {
          if (ctx.name === 'sign-out') ui.navigate('/');
          else if (ctx.form && !BUILTIN.has(ctx.name)) {
            if (ctx.form.getAttribute('data-reset-on-success') !== 'false') ui.resetForm();
            ui.toast(isVi(locale) ? SUCCESS_TEXT['vi-VN'] : SUCCESS_TEXT['en-US'], 'success');
          }
        } else if (ctx.phase === 'error' && ctx.error) {
          if (ctx.form && ctx.error.issues) ui.setFieldErrors(ctx.error.issues);
          ui.toast(errorMessage(ctx.error, locale, client.options.messages), 'error');
        }
      },
    };
    return ui;
  }
}

interface RunCtx {
  name: string;
  form: HTMLFormElement | null;
  phase: 'before' | 'success' | 'error';
  result?: unknown;
  error?: ApiError;
}

/** Runs a client hook; a throw is logged, never propagated (the run still settles). */
async function report(name: string, fn: () => unknown): Promise<void> {
  try {
    await fn();
  } catch (e) {
    console.error(`[opencloudcms] action "${name}" hook failed:`, e);
  }
}

function markPending(trigger: HTMLElement | null, form: HTMLFormElement | null): () => void {
  const undo: (() => void)[] = [];
  const busyOn = (el: Element) => {
    if (el.getAttribute('aria-busy') === 'true') return;
    el.setAttribute('aria-busy', 'true');
    undo.push(() => el.removeAttribute('aria-busy'));
  };
  const disable = (el: Element) => {
    const d = el as Element & { disabled?: boolean };
    if (typeof d.disabled !== 'boolean' || d.disabled) return;
    d.disabled = true;
    undo.push(() => {
      d.disabled = false;
    });
  };
  if (trigger) {
    busyOn(trigger);
    disable(trigger);
  }
  if (form) {
    busyOn(form);
    form.querySelectorAll('button[type="submit"], button:not([type]), input[type="submit"]').forEach(disable);
  }
  return () => undo.reverse().forEach((f) => f());
}

// ── Field errors ─────────────────────────────────────────────────────────────────────────────────────────────────

const ERR_FOR = 'data-ocms-error-for';
const GENERATED = 'data-ocms-generated';
const MARKED = 'data-ocms-invalid';
let errSeq = 0;

function controlsNamed(form: HTMLFormElement, name: string): HTMLElement[] {
  return Array.from(form.elements).filter((el) => (el as HTMLInputElement).name === name) as HTMLElement[];
}

function messageSlot(form: HTMLFormElement, name: string): HTMLElement | null {
  return (Array.from(form.querySelectorAll(`[${ERR_FOR}]`)) as HTMLElement[]).find((el) => el.getAttribute(ERR_FOR) === name) ?? null;
}

/** Undoes `setFieldErrors` (only what the runner set: an author's own `aria-invalid` is left alone). */
export function clearFieldErrors(form: HTMLFormElement): void {
  form.querySelectorAll(`[${MARKED}]`).forEach((el) => {
    const id = el.getAttribute(MARKED) ?? '';
    el.removeAttribute(MARKED);
    el.removeAttribute('aria-invalid');
    const rest = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((t) => t && t !== id);
    if (rest.length) el.setAttribute('aria-describedby', rest.join(' '));
    else el.removeAttribute('aria-describedby');
  });
  form.querySelectorAll(`[${ERR_FOR}]`).forEach((el) => {
    if (el.hasAttribute(GENERATED)) el.remove();
    else el.textContent = '';
  });
}

/** `['input', <name>, ...]` issues → `aria-invalid` on the controls named `<name>` and the first message in `[data-ocms-error-for]`. */
export function setFieldErrors(form: HTMLFormElement, issues: ApiIssue[]): void {
  clearFieldErrors(form);
  const byName = new Map<string, string>();
  for (const i of issues ?? []) {
    if (!Array.isArray(i?.path) || i.path[0] !== 'input' || i.path.length < 2) continue;
    const field = String(i.path[1]);
    if (!byName.has(field)) byName.set(field, String(i.message ?? ''));
  }
  for (const [field, message] of byName) {
    const controls = controlsNamed(form, field);
    if (!controls.length) continue;
    let slot = messageSlot(form, field);
    if (!slot) {
      slot = document.createElement('span');
      slot.className = 'ocms-field-error';
      slot.setAttribute(ERR_FOR, field);
      slot.setAttribute(GENERATED, '');
      controls[controls.length - 1].after(slot);
    }
    if (!slot.id) slot.id = `ocms-err-${++errSeq}`;
    slot.textContent = message;
    for (const c of controls) {
      c.setAttribute('aria-invalid', 'true');
      c.setAttribute(MARKED, slot.id);
      const ids = (c.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
      if (!ids.includes(slot.id)) c.setAttribute('aria-describedby', [...ids, slot.id].join(' '));
    }
  }
}

// ── Default toast ────────────────────────────────────────────────────────────────────────────────────────────────

const TOAST_CSS = [
  ':where(.ocms-toasts){position:fixed;right:1rem;bottom:1rem;z-index:2147483000;display:flex;flex-direction:column;gap:.5rem;max-width:min(24rem,calc(100vw - 2rem))}',
  ':where(.ocms-toast){padding:.75rem 1rem;border-radius:.5rem;background:#1f2937;color:#fff;box-shadow:0 4px 16px rgba(0,0,0,.2)}',
  ':where(.ocms-toast[data-tone="error"]){background:#b91c1c}',
  ':where(.ocms-toast[data-tone="success"]){background:#15803d}',
].join('');

function domToast(message: string, tone: 'success' | 'error' | 'info' = 'info'): void {
  if (!hasDom() || !document.body) return;
  if (!document.querySelector('style[data-ocms-toast]')) {
    const style = document.createElement('style');
    style.setAttribute('data-ocms-toast', '');
    style.textContent = TOAST_CSS; // `:where()`: zero specificity, any theme rule wins
    document.head?.append(style);
  }
  let box = document.querySelector('.ocms-toasts');
  if (!box) {
    box = document.createElement('div');
    box.className = 'ocms-toasts';
    document.body.append(box);
  }
  const t = document.createElement('div');
  t.className = 'ocms-toast';
  t.setAttribute('data-tone', tone);
  t.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  t.textContent = message;
  box.append(t);
  setTimeout(() => t.remove(), 5000);
}
