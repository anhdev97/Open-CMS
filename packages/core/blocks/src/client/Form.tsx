'use client';
// The `Form` element (page-actions goal 6): a container whose descendants' controls are collected by `name` and
// submitted through the SDK's action runner (same lifecycle as buttons: pending, field errors, reset, toasts).
import { resolveActionEntry, type ButtonAction } from '@opencloudcms/schema';
import type { CSSProperties, FormEvent, ReactNode } from 'react';
import { inEditor, runsTitle, useActionTrigger, warnNoProvider } from './action-scope';

const NOSCRIPT: Record<string, string> = {
  'en-US': 'This form needs JavaScript to be sent.',
  'vi-VN': 'Cần bật JavaScript để gửi biểu mẫu này.',
  'fr-FR': 'Ce formulaire nécessite JavaScript pour être envoyé.',
  'id-ID': 'Formulir ini memerlukan JavaScript untuk dikirim.',
};

export interface FormProps {
  /** A `run` action (anything else renders a form that never submits). */
  action?: ButtonAction;
  /** Reset the controls after a successful run (the runner's default behaviour). Default true. */
  resetOnSuccess?: boolean;
  id?: string;
  className?: string;
  style?: CSSProperties;
  /** Locale of the `<noscript>` hint. */
  locale?: string;
  children?: ReactNode;
}

export function Form({ action, resetOnSuccess = true, id, className, style, locale, children }: FormProps) {
  const { runner, scope } = useActionTrigger();
  const run = action?.type === 'run' ? action : undefined;
  const editor = scope?.mode === 'editor';
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    // Never a native submission: values go through the runner (or nowhere).
    e.preventDefault();
    const form = e.currentTarget;
    if (!run || inEditor(scope, form)) return;
    // Native constraints first (`required`, `type=email`, `minLength`); browsers already block an invalid submit.
    if (!form.noValidate && !form.checkValidity()) {
      form.reportValidity?.();
      return;
    }
    if (!runner) {
      warnNoProvider(run.name);
      return;
    }
    void runner.run(form, {
      name: run.name,
      params: resolveActionEntry(run, scope?.entry).params ?? {},
      input: collectFormInput(form),
      form,
      page: scope?.page,
      preview: scope?.mode === 'preview',
    });
  };
  return (
    <form
      id={id}
      className={className}
      style={style}
      // Without JavaScript nothing is sent through the URL: POST to the page itself, which ignores it.
      method="post"
      data-reset-on-success={resetOnSuccess ? 'true' : 'false'}
      data-ocms-action={run?.name}
      title={editor && run ? runsTitle(scope, run.name) : undefined}
      data-ocms-editor={editor ? '' : undefined}
      onSubmit={onSubmit}
    >
      {children}
      <noscript>{NOSCRIPT[locale ?? ''] ?? NOSCRIPT['en-US']}</noscript>
    </form>
  );
}

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const SKIPPED_INPUTS = new Set(['submit', 'button', 'reset', 'image', 'file']);

/**
 * Values of the form's named, enabled controls, typed (goal 6): `number` inputs → number, a Checkbox without its own
 * `value` (`on`) or a Switch → boolean, a Checkbox with a `value` → that value when checked, radios → the checked value,
 * several controls with one name (or a multiple select) → array; empty values (and unchecked valued boxes) are omitted.
 */
export function collectFormInput(form: HTMLFormElement): Record<string, unknown> {
  const groups = new Map<string, { controls: number; multiple: boolean; values: unknown[] }>();
  for (const el of Array.from(form.elements)) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) continue;
    const c: Control = el;
    // `:disabled` also covers controls inside a disabled `<fieldset>` (outside its first legend), as a native submit does.
    if (!c.name || c.disabled || c.matches(':disabled')) continue;
    if (c instanceof HTMLInputElement && SKIPPED_INPUTS.has(c.type)) continue;
    let g = groups.get(c.name);
    if (!g) groups.set(c.name, (g = { controls: 0, multiple: false, values: [] }));
    const value = valueOf(c, g);
    if (value !== undefined) g.values.push(...(Array.isArray(value) ? value : [value]));
  }
  const out: Record<string, unknown> = {};
  for (const [name, g] of groups) {
    if (g.multiple || g.controls > 1) {
      if (g.values.length) out[name] = g.values;
    } else if (g.values.length) out[name] = g.values[0];
  }
  return out;
}

function valueOf(c: Control, g: { controls: number; multiple: boolean }): unknown {
  if (c instanceof HTMLSelectElement) {
    g.controls++;
    if (c.multiple) {
      g.multiple = true;
      const v = Array.from(c.selectedOptions).map((o) => o.value).filter((x) => x !== '');
      return v.length ? v : undefined;
    }
    return c.value === '' ? undefined : c.value;
  }
  if (c instanceof HTMLTextAreaElement) {
    g.controls++;
    return c.value === '' ? undefined : c.value;
  }
  switch (c.type) {
    case 'radio':
      // One radio group is one control.
      if (g.controls === 0) g.controls = 1;
      return c.checked ? c.value : undefined;
    case 'checkbox': {
      g.controls++;
      const boolean = c.getAttribute('role') === 'switch' || !c.hasAttribute('value') || c.value === 'on';
      if (boolean) return c.checked;
      return c.checked ? c.value : undefined;
    }
    case 'number':
    case 'range': {
      g.controls++;
      if (c.value === '') return undefined;
      const n = Number(c.value);
      return Number.isFinite(n) ? n : undefined;
    }
    default:
      g.controls++;
      return c.value === '' ? undefined : c.value;
  }
}
