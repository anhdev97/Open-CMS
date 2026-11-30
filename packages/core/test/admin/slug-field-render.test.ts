// @vitest-environment happy-dom
// Entry form slug field (B1, Q2): the hint follows the server rule, and only the pattern's source fields re-render it.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';

const renders = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../admin/src/pages/content/SlugField', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../admin/src/pages/content/SlugField')>();
  return {
    ...actual,
    SlugField: (p: Parameters<typeof actual.SlugField>[0]) => {
      renders.n++;
      return actual.SlugField(p);
    },
  };
});

import { Form } from '../../admin/src/components/ui/form';
import type { ContentTypeDefinition, FieldDefinition } from '../../admin/src/lib/types';
import { EntryFieldsCards } from '../../admin/src/pages/content/EntryFieldsCards';
import type { Values } from '../../admin/src/pages/content/useEntry';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fld = (name: string, kind: FieldDefinition['kind'], options: Record<string, unknown> = {}): FieldDefinition => ({
  id: `fld_${name}`, name, kind, required: false, localizable: false, indexed: false, unique: false, options,
});
const def: ContentTypeDefinition = {
  id: 'ct_product', apiId: 'product', displayName: 'Product',
  fields: [fld('name', 'text'), fld('note', 'text'), fld('slug', 'slug', { pattern: '{name}' })],
};

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  renders.n = 0;
});

async function mount(defaults: Values): Promise<UseFormReturn<Values>> {
  let form!: UseFormReturn<Values>;
  function Harness() {
    form = useForm<Values>({ defaultValues: defaults });
    return createElement(Form, { ...form, children: createElement(EntryFieldsCards, { def, locale: 'en-US', files: [], form, documentId: 'doc-1' }) });
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(Harness)));
  return form;
}
const hint = () => [...host!.querySelectorAll('p')].map((p) => p.textContent ?? '').find((t) => t.includes('{name}')) ?? '';

describe('entry form slug field', () => {
  it('a generated slug keeps "follows the pattern" after its source field is edited (B1)', async () => {
    const form = await mount({ name: 'Old Name', note: '', slug: 'old-name' });
    expect(hint()).toMatch(/^Generated/);
    await act(async () => form.setValue('name', 'New Name'));
    expect(hint()).toMatch(/^Generated/);
    expect(hint()).toContain('new-name');
  });

  it('a custom stored slug shows the custom hint', async () => {
    await mount({ name: 'Old Name', note: '', slug: 'my-own' });
    expect(hint()).toMatch(/^Custom/);
  });

  it('typing in a field the pattern does not use does not re-render the slug field (Q2)', async () => {
    const form = await mount({ name: 'Old Name', note: '', slug: 'old-name' });
    const before = renders.n;
    await act(async () => form.setValue('note', 'typing elsewhere'));
    await act(async () => form.setValue('note', 'typing elsewhere more'));
    expect(renders.n).toBe(before);
    await act(async () => form.setValue('name', 'Changed'));
    expect(renders.n).toBeGreaterThan(before);
  });
});
