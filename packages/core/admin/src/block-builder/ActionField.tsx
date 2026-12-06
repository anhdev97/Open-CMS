'use client';

// Button action (spec §2, page-actions goals 2, 5, 11): Link (no action) / Open / Close / Toggle overlay / Scroll to /
// Run an action. Overlay and scroll take a target box with the known names as suggestions: invalid targets show an
// inline error and are not written; a valid name that is not known is written with a warning (overlays are named per
// page). "Run an action" picks a project action from the server's manifest (or a built-in) and fills its params,
// checked like the server checks them; a stored run action is always kept as it is (an unknown name, or a manifest
// that cannot be loaded, shows a warning, never a silent switch to a link). Used by the composed Button / Image / Box /
// Card / Form of the block builder and, as the page editor's custom field, by `b.action()`.
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createUsePuck, type CustomFieldRender } from '@puckeditor/core';
import type { BlockRegistry } from '@opencloudcms/core/blocks';
import {
  ANCHOR_ID_RE, CURRENT_ENTRY, OVERLAY_NAME_RE, validateButtonAction,
  type ActionManifest, type ButtonAction, type ComposedNode,
} from '@opencloudcms/schema';
import { Input } from '../components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { getActiveLocale, t } from '../i18n';
import { actionChoices, paramFields, useActionManifest, type ManifestState, type ParamField } from '../lib/actions';
import { BlocksContext } from '../page-editor/blocks-context';
import { EntryPicker } from '../page-editor/EntryPicker';
import { BaseContext, useEditorInfo, type BaseState } from '../page-editor/editor-context';
import { rootPropsToLayout } from '../page-editor/field-logic';
import { FieldShell, fieldLabel } from '../page-editor/FieldShell';
import { useBindScope, useBuilder } from './context';

type Choice = 'link' | 'open' | 'close' | 'toggle' | 'scroll' | 'run';
const CHOICES: readonly Choice[] = ['link', 'open', 'close', 'toggle', 'scroll', 'run'];
const CHOICE_KEYS: Record<Choice, string> = {
  link: 'blockBuilder.action.link',
  open: 'blockBuilder.action.open',
  close: 'blockBuilder.action.close',
  toggle: 'blockBuilder.action.toggle',
  scroll: 'blockBuilder.action.scroll',
  run: 'blockBuilder.action.run',
};

type RunAction = Extract<ButtonAction, { type: 'run' }>;
type ParamValue = string | number | boolean | null;

const choiceOf = (v: ButtonAction | null | undefined, runOnly?: boolean): Choice =>
  runOnly || v?.type === 'run' ? 'run' : !v ? 'link' : v.type === 'scroll' ? 'scroll' : v.op;
const targetOf = (v: ButtonAction | null | undefined): string => (v && v.type !== 'run' && typeof v.target === 'string' ? v.target : '');

/** The action for an overlay/scroll choice and target text, or why it cannot be written. */
function build(choice: Exclude<Choice, 'run'>, text: string): { action: ButtonAction | null } | { error: 'required' | 'name' | 'anchor' } {
  const target = text.trim();
  if (choice === 'link') return { action: null };
  if (choice === 'scroll') {
    if (!target) return { error: 'required' };
    return ANCHOR_ID_RE.test(target) ? { action: { type: 'scroll', target } } : { error: 'anchor' };
  }
  if (!target) return choice === 'close' ? { action: { type: 'overlay', op: 'close' } } : { error: 'required' };
  return OVERLAY_NAME_RE.test(target) ? { action: { type: 'overlay', op: choice, target } } : { error: 'name' };
}

export interface ActionEditorProps {
  id: string;
  label: string;
  value: ButtonAction | null | undefined;
  /** `null`: a plain link button. */
  onChange: (v: ButtonAction | null) => void;
  /** Overlay names on the page; `null` when they cannot be known here (the block builder). */
  overlays: readonly string[] | null;
  /** Element ids offered as scroll targets; `null` when they cannot be known here (the page editor). */
  anchors: readonly string[] | null;
  readOnly?: boolean;
  /** A Form's action: only "Run an action". */
  runOnly?: boolean;
  /**
   * Content type of the entry the trigger sits in (block binding / CollectionList item, or the detail template's
   * type): `entryRef` params of that type may be bound to the current entry.
   */
  entryApiId?: string | null;
  /** The action manifest; read from the server (`GET /api/actions/manifest`) when not given. */
  manifest?: ManifestState;
}

export function ActionEditor({ id, label, value, onChange, overlays, anchors, readOnly, runOnly, entryApiId, manifest }: ActionEditorProps) {
  const [choice, setChoice] = useState<Choice>(() => choiceOf(value, runOnly));
  const [text, setText] = useState(() => targetOf(value));
  // The value last written here: a different value from outside (undo, another item) resets the editor.
  const last = useRef(JSON.stringify(value ?? null));
  useEffect(() => {
    const k = JSON.stringify(value ?? null);
    if (k === last.current) return;
    last.current = k;
    setChoice(choiceOf(value, runOnly));
    setText(targetOf(value));
  }, [value, runOnly]);
  const loaded = useActionManifest(!manifest && choice === 'run');
  const state = manifest ?? loaded;

  const write = (action: ButtonAction | null) => {
    const k = JSON.stringify(action);
    if (k === last.current) return;
    last.current = k;
    onChange(action);
  };

  const apply = (c: Choice, s: string) => {
    setChoice(c);
    setText(s);
    // "Run an action" writes once an action is picked (below).
    if (c === 'run') return;
    const r = build(c, s);
    if ('action' in r) write(r.action);
  };

  const choices = runOnly ? (['run'] as const) : CHOICES;
  const select = (
    <Select value={choice} disabled={readOnly} onValueChange={(c) => apply(c as Choice, text)}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {choices.map((c) => (
          <SelectItem key={c} value={c}>
            {t(CHOICE_KEYS[c])}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  if (choice === 'run') {
    return (
      <FieldShell id={id} label={label}>
        <div className="space-y-2">
          {select}
          <RunEditor
            id={id}
            value={value?.type === 'run' ? value : null}
            state={state}
            overlays={overlays}
            entryApiId={entryApiId ?? null}
            readOnly={readOnly}
            onChange={write}
          />
        </div>
      </FieldShell>
    );
  }

  const result = build(choice, text);
  const error = 'error' in result ? result.error : null;
  const scroll = choice === 'scroll';
  const known = (scroll ? anchors : overlays) ?? [];
  const target = text.trim();
  const listId = `${id}-targets`;
  const warning =
    !error && target && !known.includes(target) && (scroll ? anchors : overlays) !== null
      ? t(scroll ? 'blockBuilder.action.anchorNotFound' : 'blockBuilder.action.overlayNotFound', { name: target })
      : null;
  const hint =
    error === 'required'
      ? t(scroll ? 'blockBuilder.action.scrollRequired' : 'blockBuilder.action.overlayRequired')
      : !error && choice === 'close' && !target
        ? t('blockBuilder.action.closeHint')
        : !error && !scroll && overlays === null
          ? t('blockBuilder.action.perPage')
          : null;
  const errorText = error === 'name' ? t('blockBuilder.pattern.name') : error === 'anchor' ? t('blockBuilder.pattern.anchor') : null;

  return (
    <FieldShell id={id} label={label}>
      <div className="space-y-2">
        {select}
        {error && (
          <p data-action-pending className="text-xs text-muted-foreground">
            {t('blockBuilder.action.pending')}
          </p>
        )}
        {choice !== 'link' && (
          <div className="space-y-1">
            <Input
              data-action-target
              aria-label={t(scroll ? 'blockBuilder.action.scrollTarget' : 'blockBuilder.action.overlayTarget')}
              placeholder={t(scroll ? 'blockBuilder.action.scrollTarget' : 'blockBuilder.action.overlayTarget')}
              list={listId}
              value={text}
              disabled={readOnly}
              aria-invalid={errorText ? true : undefined}
              aria-describedby={`${id}-msg`}
              onChange={(e) => apply(choice, e.target.value)}
            />
            <datalist id={listId}>
              {known.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            <div id={`${id}-msg`}>
              {errorText && (
                <p data-action-error className="text-xs text-destructive">
                  {errorText}
                </p>
              )}
              {warning && (
                <p data-action-warning className="text-xs text-warning">
                  {warning}
                </p>
              )}
              {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
            </div>
          </div>
        )}
      </div>
    </FieldShell>
  );
}

// ---- Run an action ----

/** Text shown in a param's input for a stored value. */
const draftOf = (v: unknown): ParamValue | undefined =>
  v === undefined ? undefined : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null ? v : String(v);

/** A param's input text → the value to store (`undefined`: absent). Numbers that do not parse stay text (invalid). */
function parseParam(f: ParamField, raw: ParamValue | undefined): ParamValue | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (f.input === 'number' && typeof raw === 'string') {
    const n = Number(raw.trim());
    return raw.trim() !== '' && Number.isFinite(n) ? n : raw;
  }
  if ((f.input === 'text' || f.input === 'url' || f.input === 'overlay') && typeof raw === 'string') return f.input === 'text' ? raw : raw.trim();
  return raw;
}

/** Param name → its issue (`required` or `invalid`), checked with the schema's (server's) rules. */
function paramIssues(manifest: ActionManifest, name: string, params: Record<string, ParamValue>, entryApiId: string | null): Map<string, 'required' | 'invalid'> {
  const out = new Map<string, 'required' | 'invalid'>();
  // The current entry is valid only where the trigger sits in an entry of the param's type.
  for (const i of validateButtonAction({ type: 'run', name, params }, [], manifest, { entry: { apiId: entryApiId } })) {
    if (i.path[0] !== 'params' || typeof i.path[1] !== 'string') continue;
    const k = i.path[1];
    if (!out.has(k)) out.set(k, params[k] === undefined ? 'required' : 'invalid');
  }
  return out;
}

const NONE = '__none__';

interface RunEditorProps {
  id: string;
  value: RunAction | null;
  state: ManifestState;
  overlays: readonly string[] | null;
  entryApiId: string | null;
  readOnly?: boolean;
  onChange: (v: RunAction) => void;
}

function RunEditor({ id, value, state, overlays, entryApiId, readOnly, onChange }: RunEditorProps) {
  const locale = getActiveLocale();
  const [name, setName] = useState(value?.name ?? '');
  const [drafts, setDrafts] = useState<Record<string, ParamValue>>(() => ({ ...(value?.params ?? {}) }));
  const seen = useRef(JSON.stringify(value ?? null));
  useEffect(() => {
    const k = JSON.stringify(value ?? null);
    if (k === seen.current) return;
    seen.current = k;
    setName(value?.name ?? '');
    setDrafts({ ...(value?.params ?? {}) });
  }, [value]);

  const manifest = state.status === 'ok' ? state.manifest : null;
  const choices = useMemo(() => (manifest ? actionChoices(manifest, locale) : []), [manifest, locale]);
  const def = manifest?.actions.find((a) => a.name === name);
  const fields = useMemo(() => (def ? paramFields(def, { locale, entryApiId }) : []), [def, locale, entryApiId]);
  const known = choices.some((c) => c.name === name);

  // Every param's value as it would be stored (invalid ones included, to report them).
  const parsed: Record<string, ParamValue> = {};
  for (const f of fields) {
    const v = parseParam(f, drafts[f.name]);
    if (v !== undefined) parsed[f.name] = v;
  }
  const issues = manifest && def ? paramIssues(manifest, name, parsed, entryApiId) : new Map<string, 'required' | 'invalid'>();

  const emit = (n: string, next: Record<string, ParamValue>) => {
    const d = manifest?.actions.find((a) => a.name === n);
    const fs = d ? paramFields(d, { locale, entryApiId }) : [];
    const values: Record<string, ParamValue> = {};
    for (const f of fs) {
      const v = parseParam(f, next[f.name]);
      if (v !== undefined) values[f.name] = v;
    }
    // Invalid values are shown, not written: the param keeps its last written value.
    const prev = JSON.parse(seen.current) as RunAction | null;
    const bad = manifest ? paramIssues(manifest, n, values, entryApiId) : new Map();
    for (const [k, why] of bad) {
      if (why !== 'invalid') continue;
      const kept = prev?.name === n ? prev.params?.[k] : undefined;
      if (kept === undefined) delete values[k];
      else values[k] = kept;
    }
    const action: RunAction = Object.keys(values).length ? { type: 'run', name: n, params: values } : { type: 'run', name: n };
    const k = JSON.stringify(action);
    if (k === seen.current) return;
    seen.current = k;
    onChange(action);
  };

  const pickAction = (n: string) => {
    if (n === name) return;
    setName(n);
    setDrafts({});
    emit(n, {});
  };
  const setParam = (k: string, v: ParamValue | undefined) => {
    const next = { ...drafts };
    if (v === undefined) delete next[k];
    else next[k] = v;
    setDrafts(next);
    emit(name, next);
  };

  const warning =
    state.status === 'error'
      ? t('blockBuilder.action.manifestFailed')
      : manifest && name && !known
        ? t('blockBuilder.action.unknownAction', { name })
        : null;
  const nameLabel = (n: string) => choices.find((c) => c.name === n)?.label ?? n;

  return (
    <div className="space-y-2">
      <Select value={name} disabled={readOnly || !manifest} onValueChange={pickAction}>
        <SelectTrigger data-action-name="" aria-label={t('blockBuilder.action.actionName')} className="w-full">
          <SelectValue placeholder={state.status === 'loading' && !name ? t('blockBuilder.action.loading') : t('blockBuilder.action.pickAction')}>
            {name ? nameLabel(name) : undefined}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {choices.map((c) => (
            <SelectItem key={c.name} value={c.name}>
              {c.label}
            </SelectItem>
          ))}
          {name && !known && (
            <SelectItem value={name} disabled>
              {name}
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      {warning && (
        <p data-action-warning role="status" className="text-xs text-warning">
          {warning}
        </p>
      )}
      {fields.map((f) => (
        <ParamInput
          key={f.name}
          id={`${id}-p-${f.name}`}
          field={f}
          value={drafts[f.name]}
          issue={issues.get(f.name) ?? null}
          overlays={overlays}
          readOnly={readOnly}
          onChange={(v) => setParam(f.name, v)}
        />
      ))}
    </div>
  );
}

interface ParamInputProps {
  id: string;
  field: ParamField;
  value: ParamValue | undefined;
  issue: 'required' | 'invalid' | null;
  overlays: readonly string[] | null;
  readOnly?: boolean;
  onChange: (v: ParamValue | undefined) => void;
}

function ParamInput({ id, field: f, value, issue, overlays, readOnly, onChange }: ParamInputProps) {
  const msgId = `${id}-msg`;
  const invalid = issue ? true : undefined;
  const text = (props: { type?: string; list?: string; min?: number; max?: number; maxLength?: number }) => (
    <Input
      id={id}
      {...props}
      value={value === undefined || value === null ? '' : String(draftOf(value))}
      disabled={readOnly}
      aria-invalid={invalid}
      aria-describedby={msgId}
      placeholder={f.input === 'number' && f.default !== undefined ? String(f.default) : undefined}
      onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
    />
  );
  let control;
  switch (f.input) {
    case 'number':
      control = text({ type: 'number', min: f.min, max: f.max });
      break;
    case 'text':
      control = text({ maxLength: f.maxLength });
      break;
    case 'url':
      control = text({ type: 'text' });
      break;
    case 'overlay': {
      const listId = `${id}-overlays`;
      control = (
        <>
          {text({ list: listId })}
          <datalist id={listId}>
            {(overlays ?? []).map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </>
      );
      break;
    }
    case 'boolean':
    case 'select': {
      const options = f.input === 'boolean' ? ['true', 'false'] : (f.options ?? []);
      const label = (o: string) => (f.input === 'boolean' ? t(o === 'true' ? 'blockBuilder.yes' : 'blockBuilder.no') : o);
      const current = value === undefined || value === null ? NONE : String(value);
      control = (
        <Select
          value={current}
          disabled={readOnly}
          onValueChange={(v) => onChange(v === NONE ? undefined : f.input === 'boolean' ? v === 'true' : v)}
        >
          <SelectTrigger id={id} className="w-full" aria-invalid={invalid} aria-describedby={msgId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(!f.required || current === NONE) && <SelectItem value={NONE}>{t('blockBuilder.none')}</SelectItem>}
            {options.map((o) => (
              <SelectItem key={o} value={o}>
                {label(o)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
      break;
    }
    case 'entry':
      control = <EntryParam id={id} field={f} value={value} readOnly={readOnly} onChange={onChange} />;
      break;
  }
  return (
    <div data-param={f.name} className="space-y-1">
      <FieldShell id={id} label={f.required ? `${f.label} *` : f.label}>
        {control}
      </FieldShell>
      <div id={msgId}>
        {issue && (
          <p data-param-error className="text-xs text-destructive">
            {t(issue === 'required' ? 'blockBuilder.action.paramRequired' : 'blockBuilder.action.paramInvalid')}
          </p>
        )}
      </div>
    </div>
  );
}

/** An `entryRef` param: an entry of its type, or (where the trigger sits in such an entry) the current entry. */
function EntryParam({ id, field: f, value, readOnly, onChange }: Omit<ParamInputProps, 'issue' | 'overlays'>) {
  const current = value === CURRENT_ENTRY;
  const picked = typeof value === 'string' && !current ? [value] : [];
  return (
    <div className="space-y-2">
      {f.currentEntry && (
        <Select value={current ? 'current' : 'pick'} disabled={readOnly} onValueChange={(m) => onChange(m === 'current' ? CURRENT_ENTRY : undefined)}>
          <SelectTrigger data-entry-mode="" className="w-full" aria-label={t('blockBuilder.action.entryMode')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="pick">{t('blockBuilder.action.entryPick')}</SelectItem>
            <SelectItem value="current">{t('blockBuilder.action.entryCurrent')}</SelectItem>
          </SelectContent>
        </Select>
      )}
      {current ? (
        <p className="text-xs text-muted-foreground">{t('blockBuilder.action.entryCurrentHint')}</p>
      ) : (
        <EntryPicker id={id} apiId={f.apiId ?? ''} selected={picked} multiple={false} readOnly={readOnly} onChange={(ids) => onChange(ids[0])} />
      )}
    </div>
  );
}

/** `anchorId`s of `tree` that are valid scroll targets, first seen, in tree order. */
export function treeAnchorIds(tree: ComposedNode): string[] {
  const out: string[] = [];
  const walk = (n: ComposedNode) => {
    const a = n.props?.anchorId;
    if (typeof a === 'string' && ANCHOR_ID_RE.test(a) && !out.includes(a)) out.push(a);
    for (const c of n.children ?? []) walk(c);
  };
  walk(tree);
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** One overlay block placed on a page: its own `name` (`valid` when it is a valid overlay name) or the default name. */
export interface OverlayNameEntry {
  name: string;
  valid: boolean;
}

type Placement = { own: unknown; fallback: unknown };

/**
 * Overlay blocks in Puck page data or a block list, in page order: content, zones, nested slot or list props, and the
 * root `region__<name>` blocks of regions the page replaces (root prop `regionMode__<name>` = `replace`).
 */
function overlayPlacements(data: unknown, registry: Pick<BlockRegistry, 'get'>): Placement[] {
  const out: Placement[] = [];
  const visit = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (!isObj(v)) return;
    if (typeof v.type === 'string' && isObj(v.props)) {
      const def = registry.get(v.type);
      if (def?.kind === 'overlay') out.push({ own: v.props.name, fallback: (def.fields as Record<string, { default?: unknown }>).name?.default });
      for (const p of Object.values(v.props)) if (Array.isArray(p)) visit(p);
      return;
    }
    // A list-field row (no `type`): its slots and nested lists.
    for (const p of Object.values(v)) if (Array.isArray(p)) visit(p);
  };
  if (Array.isArray(data)) visit(data);
  if (!isObj(data)) return out;
  visit(data.content);
  if (isObj(data.zones)) for (const z of Object.values(data.zones)) visit(z);
  const rootProps = isObj(data.root) && isObj(data.root.props) ? data.root.props : {};
  for (const [k, v] of Object.entries(rootProps)) {
    if (k.startsWith('region__') && rootProps[`regionMode__${k.slice('region__'.length)}`] === 'replace') visit(v);
  }
  return out;
}

/** Each overlay placement's own `name` (`valid: false` when it is not a valid overlay name) or, when unset, its default. */
export function overlayNameEntries(data: unknown, registry: Pick<BlockRegistry, 'get'>): OverlayNameEntry[] {
  const out: OverlayNameEntry[] = [];
  for (const { own, fallback } of overlayPlacements(data, registry)) {
    const name = typeof own === 'string' && own ? own : typeof fallback === 'string' ? fallback : '';
    if (name) out.push({ name, valid: OVERLAY_NAME_RE.test(name) });
  }
  return out;
}

/**
 * Names of the overlay blocks placed in Puck page data (see `overlayPlacements`): the item's `name` when it is a
 * valid overlay name, else the block's default name. First seen, in page order.
 */
export function overlayNamesInData(data: unknown, registry: Pick<BlockRegistry, 'get'>): string[] {
  const out: string[] = [];
  for (const { own, fallback } of overlayPlacements(data, registry)) {
    const name = typeof own === 'string' && OVERLAY_NAME_RE.test(own) ? own : typeof fallback === 'string' ? fallback : '';
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * Overlays the base page adds to this page: those in the base's regions the page shows as they are (`default`), from
 * the editor root props (base choice and region modes).
 */
export function baseOverlayEntries(base: BaseState, rootProps: Record<string, unknown> | undefined): OverlayNameEntry[] {
  if (base.status !== 'ok' || !base.frame || !base.registry) return [];
  const regions = rootPropsToLayout(rootProps ?? {})?.regions ?? {};
  const out: OverlayNameEntry[] = [];
  for (const r of base.regions) if ((regions[r] ?? 'default') === 'default') out.push(...overlayNameEntries(base.frame.props[`region__${r}`], base.registry));
  return out;
}

const asAction = (v: unknown): ButtonAction | null =>
  isObj(v) && (v.type === 'overlay' || v.type === 'scroll' || v.type === 'run') ? (v as ButtonAction) : null;

/**
 * Composed `action` in the block builder (Button, Image, Box, Card; a Form's with `metadata.runOnly`): overlay names
 * are per page (free text); anchors of this block; the current entry is the binding's (or the CollectionList item's).
 */
export const ComposedActionField: CustomFieldRender<unknown> = ({ field, name, id, value, onChange, readOnly }) => {
  const m = useBuilder();
  const scope = useBindScope();
  const runOnly = (field as { metadata?: { runOnly?: boolean } }).metadata?.runOnly === true;
  return (
    <ActionEditor
      id={id}
      label={fieldLabel(field, name)}
      value={asAction(value)}
      onChange={(v) => onChange(v ?? undefined)}
      overlays={null}
      anchors={m.anchors}
      readOnly={readOnly || m.readOnly}
      runOnly={runOnly}
      entryApiId={scope.apiId || null}
    />
  );
};

const usePuck = createUsePuck();
const NO_BLOCKS: Pick<BlockRegistry, 'get'> = { get: () => undefined };

/**
 * `b.action()` in the page editor (`null` = link): the overlays placed on this page and on its base page are
 * suggested; on a detail template the current entry is the template's entry.
 */
export const PageActionField: CustomFieldRender<ButtonAction | null> = ({ field, name, id, value, onChange, readOnly }) => {
  const registry = useContext(BlocksContext) ?? NO_BLOCKS;
  const base = useContext(BaseContext);
  const { routeApiId } = useEditorInfo();
  const data = usePuck((s) => s.appState.data);
  const overlays = useMemo(() => {
    const own = overlayNamesInData(data, registry);
    const fromBase = baseOverlayEntries(base, data.root?.props as Record<string, unknown> | undefined)
      .filter((e) => e.valid)
      .map((e) => e.name);
    return [...new Set([...own, ...fromBase])];
  }, [data, registry, base]);
  return (
    <ActionEditor
      id={id}
      label={fieldLabel(field, name)}
      value={asAction(value)}
      onChange={onChange}
      overlays={overlays}
      anchors={null}
      readOnly={readOnly}
      entryApiId={routeApiId ?? null}
    />
  );
};
