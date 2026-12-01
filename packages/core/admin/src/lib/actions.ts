// Page actions in the builder (page-actions goals 2, 4, 11): the server's action manifest, read with the admin's own
// api client (`GET /api/actions/manifest`, never the storefront SDK), the actions an admin may pick and the field of
// each param kind. Pure helpers plus one cached request; the editor lives in `block-builder/ActionField.tsx`.
import { useEffect, useState } from 'react';
import { BUILTIN_ACTIONS, localizedText, type ActionManifest, type Locale, type ManifestParam } from '@opencloudcms/schema';
import { t } from '../i18n';
import { api } from './api';

type ManifestAction = ActionManifest['actions'][number];

let pending: Promise<ActionManifest> | null = null;

/** The action manifest, requested once per admin session; a failed request is retried on the next call. */
export function getActionManifest(): Promise<ActionManifest> {
  if (!pending) {
    pending = api<ActionManifest>('/api/actions/manifest').then(
      (m) => ({ actions: Array.isArray(m?.actions) ? m.actions : [] }),
      (e) => {
        pending = null;
        throw e;
      },
    );
  }
  return pending;
}

/** Forgets the cached manifest (tests). */
export function resetActionManifest(): void {
  pending = null;
}

export type ManifestState = { status: 'loading' } | { status: 'error' } | { status: 'ok'; manifest: ActionManifest };

/** The manifest as React state (`loading` until the request settles); requested only while `enabled`. */
export function useActionManifest(enabled = true): ManifestState {
  const [state, setState] = useState<ManifestState>({ status: 'loading' });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    getActionManifest().then(
      (manifest) => live && setState({ status: 'ok', manifest }),
      () => live && setState({ status: 'error' }),
    );
    return () => {
      live = false;
    };
  }, [enabled]);
  return state;
}

/** Labels of the built-in (client-side) actions, in the admin's locale. */
function builtinLabel(name: string): string {
  switch (name) {
    case 'sign-in':
      return t('blockBuilder.action.builtin.signIn');
    case 'sign-out':
      return t('blockBuilder.action.builtin.signOut');
    case 'navigate-back':
      return t('blockBuilder.action.builtin.navigateBack');
    default:
      return name;
  }
}

export interface ActionChoice {
  name: string;
  label: string;
  /** `sign-in`, `sign-out`, `navigate-back`: always available, no params. */
  builtin: boolean;
}

/** What the action select offers: the project's actions (manifest order), then the built-ins. */
export function actionChoices(manifest: ActionManifest, locale: Locale): ActionChoice[] {
  return [
    ...manifest.actions.map((a) => ({ name: a.name, label: localizedText(a.label as never, locale, a.name) || a.name, builtin: false })),
    ...BUILTIN_ACTIONS.map((name) => ({ name, label: builtinLabel(name), builtin: true })),
  ];
}

/** Action label by name (the editor tooltip "Runs <label>"). */
export function actionLabels(manifest: ActionManifest, locale: Locale): Record<string, string> {
  return Object.fromEntries(actionChoices(manifest, locale).map((c) => [c.name, c.label]));
}

export type ParamInput = 'text' | 'number' | 'boolean' | 'select' | 'entry' | 'overlay' | 'url';

/** The builder field of one param. */
export interface ParamField {
  name: string;
  label: string;
  required: boolean;
  input: ParamInput;
  /** select */
  options?: string[];
  /** number */
  min?: number;
  max?: number;
  default?: number | boolean;
  /** text */
  maxLength?: number;
  /** entry: the content type to pick from. */
  apiId?: string;
  /** entry: "Current entry" may be chosen (the trigger sits in an entry of `apiId`). */
  currentEntry?: boolean;
}

/**
 * The fields of `def`'s params, in declaration order. `entryApiId`: the content type of the entry the trigger sits in
 * (the block binding or CollectionList item in the block builder, the detail template's type in the page editor); an
 * `entryRef` param of that type may then be bound to the current entry.
 */
export function paramFields(def: ManifestAction, ctx: { locale: Locale; entryApiId?: string | null }): ParamField[] {
  return def.params.map((p: ManifestParam): ParamField => {
    const base = { name: p.name, label: localizedText(p.label as never, ctx.locale, p.name) || p.name, required: p.required };
    switch (p.kind) {
      case 'text':
        return { ...base, input: 'text', ...(p.max !== undefined ? { maxLength: p.max } : {}) };
      case 'number':
        return {
          ...base, input: 'number',
          ...(p.min !== undefined ? { min: p.min } : {}),
          ...(p.max !== undefined ? { max: p.max } : {}),
          ...(p.default !== undefined ? { default: p.default } : {}),
        };
      case 'boolean':
        return { ...base, input: 'boolean', ...(p.default !== undefined ? { default: p.default } : {}) };
      case 'select':
        return { ...base, input: 'select', options: [...p.options] };
      case 'entryRef':
        return { ...base, input: 'entry', apiId: p.apiId, currentEntry: !!ctx.entryApiId && ctx.entryApiId === p.apiId };
      case 'overlay':
        return { ...base, input: 'overlay' };
      case 'url':
        return { ...base, input: 'url' };
    }
  });
}

/** `action.param` names of `invalid_action_params` issues (`path: [action, param]`), each once, for the publish toast. */
export function actionIssueNames(issues: readonly unknown[]): string {
  const out: string[] = [];
  for (const i of issues) {
    const path = i && typeof i === 'object' ? (i as { path?: unknown }).path : undefined;
    if (!Array.isArray(path) || !path.length) continue;
    const name = path.map(String).join('.');
    if (!out.includes(name)) out.push(name);
  }
  return out.join(', ');
}
