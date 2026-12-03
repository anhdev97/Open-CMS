'use client';
// Where page-action triggers render (page-actions goals 5, 6, 11): the live site, a draft preview or the editor, and
// which page they belong to. `createCmsPage` mounts one around the page; composed blocks on the editor canvas mount
// an `editor` one. Triggers outside any scope run as on the live site, without `page`.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useActionRunner, type ActionRunner } from '@opencloudcms/client';
import { closeOverlay, openOverlay } from './overlay-store';

export type ActionMode = 'live' | 'preview' | 'editor';
export interface ActionPage {
  documentId: string;
  locale: string;
}
export interface ActionScopeValue {
  mode: ActionMode;
  page?: ActionPage;
  /** Action labels by name (from the action manifest) for the editor tooltip "Runs <label>". */
  labels?: Record<string, string>;
  /** Editor tooltip text with `{label}` (the admin's locale). Default `Runs {label}`. */
  runsText?: string;
  /**
   * `documentId` of the page's entry (a detail template's route entry): what `entryRef` params bound to the current
   * entry (`CURRENT_ENTRY`) send from code blocks. Composed blocks resolve them to their own entry at render.
   */
  entry?: string;
}

const ScopeContext = createContext<ActionScopeValue | null>(null);

/**
 * Nested scopes inherit `page`, `labels`, `runsText` and `entry`; an `editor` scope stays `editor` all the way down.
 * A `preview` scope puts the provider's runner in draft preview (`runner.setPreview`) while it is mounted, so
 * `useAction` in custom components is blocked like block triggers (only `previewSafe` actions run).
 */
export function ActionScope({ mode, page, labels, runsText, entry, children }: ActionScopeValue & { children?: ReactNode }) {
  const parent = useContext(ScopeContext);
  const runner = useOptionalRunner();
  const [previewKey] = useState(() => ({}));
  const preview = parent?.mode !== 'editor' && mode === 'preview';
  // Set during render as well (idempotent per key): children's mount effects run before this scope's effect, and a
  // run they start must already be a preview run. A render React discards may leave preview on: fail closed.
  if (runner && preview) runner.setPreview(true, previewKey);
  useEffect(() => {
    if (!runner || !preview) return;
    return runner.setPreview(true, previewKey);
  }, [runner, preview, previewKey]);
  const documentId = page?.documentId;
  const locale = page?.locale;
  const value = useMemo<ActionScopeValue>(
    () => ({
      mode: parent?.mode === 'editor' ? 'editor' : mode,
      page: documentId && locale ? { documentId, locale } : parent?.page,
      labels: labels ?? parent?.labels,
      runsText: runsText ?? parent?.runsText,
      entry: entry ?? parent?.entry,
    }),
    [parent, mode, documentId, locale, labels, runsText, entry],
  );
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}

export function useActionScope(): ActionScopeValue | null {
  return useContext(ScopeContext);
}

/** The provider's runner, or `null` without `<OpenCloudCmsProvider>` (admin editor, base frame, server build stubs). */
function useOptionalRunner(): ActionRunner | null {
  try {
    // useActionRunner always calls useContext before throwing: the hook order is stable either way.
    return useActionRunner();
  } catch {
    return null;
  }
}

/** One overlay-store registration per runner, however many triggers are mounted. */
const registered = new WeakMap<ActionRunner, { count: number; undo: () => void }>();

/** Runner + scope for a trigger; registers the overlay store as the runner's `openOverlay` / `closeOverlay`. */
export function useActionTrigger(): { runner: ActionRunner | null; scope: ActionScopeValue | null } {
  const runner = useOptionalRunner();
  const scope = useActionScope();
  useEffect(() => {
    if (!runner) return;
    let r = registered.get(runner);
    if (!r) {
      r = { count: 0, undo: runner.setUi({ openOverlay, closeOverlay }) };
      registered.set(runner, r);
    }
    r.count++;
    const mine = r;
    return () => {
      if (--mine.count === 0) {
        mine.undo();
        registered.delete(runner);
      }
    };
  }, [runner]);
  return { runner, scope };
}

/** Editor: the scope says so, or the trigger sits under `[data-ocms-editor]` (checked at click time). */
export const inEditor = (scope: ActionScopeValue | null, el: Element | null): boolean =>
  scope?.mode === 'editor' || !!el?.closest('[data-ocms-editor]');

const warned = new Set<string>();
/** Logged once per action name: a trigger clicked without `<OpenCloudCmsProvider>` does nothing. */
export function warnNoProvider(name: string): void {
  if (warned.has(name)) return;
  warned.add(name);
  console.warn(`[opencloudcms] action "${name}": no <OpenCloudCmsProvider> on this page, so the trigger does nothing.`);
}

/** The editor tooltip of a trigger running `name`: "Runs <label>" (label from the manifest, else the name). */
export function runsTitle(scope: ActionScopeValue | null, name: string): string {
  const label = scope?.labels?.[name] || name;
  // A function replacement: `$&` / `$'` in a label are inserted literally.
  return (scope?.runsText || 'Runs {label}').replace('{label}', () => label);
}
