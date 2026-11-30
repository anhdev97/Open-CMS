// @vitest-environment happy-dom
// Page editor header (verify obs. F): the "hides the detail page" warning shows its full text (wraps, never truncated).
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const state = { appState: { ui: { viewports: { current: { width: 1280, height: 'auto' }, options: [] } }, data: { root: { props: { title: 'Linen page', path: '/products/linen-shirt' } }, content: [] } }, history: { hasPast: false, hasFuture: false, back: () => {}, forward: () => {} } };
vi.mock('@puckeditor/core', async (orig) => ({
  ...(await orig<object>()),
  createUsePuck: () => (sel: (s: typeof state) => unknown) => sel(state),
  useGetPuck: () => () => state,
}));

import { EditorHeader, HeaderContext, type HeaderModel } from '../../admin/src/page-editor/EditorHeader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('editor header warnings', () => {
  it('the hides-the-detail-page warning wraps and carries its full text', async () => {
    const m = {
      kind: 'page', detail: null, detailPaths: { product: { path: '/products/{slug}', slugField: 'slug' } },
      locale: 'en-US', locales: ['en-US'], saveState: 'idle', saveError: null, readOnly: false, shadowedPaths: [],
      canPublish: true, publishing: false, onBack() {}, onLocaleChange() {}, onSave() {}, onPublish() {}, onViewOnWebsite() {}, onPuck() {},
    } as unknown as HeaderModel;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(HeaderContext.Provider, { value: m }, createElement(EditorHeader))));
    const warning = [...host.querySelectorAll('[role="status"]')].find((e) => e.textContent?.includes('hides'))!;
    expect(warning).toBeTruthy();
    const text = 'This page hides the detail page /products/{slug} of "linen-shirt".';
    expect(warning.textContent).toBe(text);
    expect(warning.getAttribute('title')).toBe(text);
    expect(warning.innerHTML).not.toContain('truncate');
    expect(warning.querySelector('span')!.className).toContain('whitespace-normal');
    act(() => root.unmount());
    host.remove();
  });
});
