// Detail template preview in the page editor (verify 9b): the "Preview entry" fills the template's single-entry
// composed blocks of its type in the canvas, and choosing another entry updates them.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { coreBlocks, defineBlocks, defineComposedBlock, PUCK_FORMAT_VERSION, resolvePage, writePageContent, type ContentFetcher, type Entry } from '../../blocks/src';
import { canvasProps, indexResolved } from '../../admin/src/page-editor/field-logic';

const tabs = defineComposedBlock({
  id: 'blk_ptabs01', name: 'ProductTabs', label: { 'en-US': 'Product details with tabs' }, category: 'commerce', version: 1,
  binding: { apiId: 'product', mode: 'single' },
  fields: {},
  tree: { el: 'Card', children: [{ el: 'Heading', bind: { text: { from: 'entry', path: 'name' } } }] },
});
const reg = defineBlocks([...coreBlocks, tabs]);
const A: Entry = { documentId: '11111111-1111-4111-8111-111111111111', name: 'Linen shirt', slug: 'linen-shirt' };
const B: Entry = { documentId: '22222222-2222-4222-8222-222222222222', name: 'Canvas tote', slug: 'canvas-tote' };
const fetcher: ContentFetcher = { byIds: async () => [], query: async () => [], pagePaths: async () => ({}), detailPaths: async () => ({}) };
// Stored as the seed writes it: no `entry` key.
const stored = { format: 'puck' as const, formatVersion: PUCK_FORMAT_VERSION, data: { root: { props: {} }, content: [{ type: 'ProductTabs', props: { id: 'tabs-1', _v: 1 } }] } };

async function canvasHtml(route: Entry, live: Record<string, unknown>) {
  const content = writePageContent(stored.data as never, reg);
  const out = await resolvePage(content, reg, fetcher, { locale: 'en-US', defaultLocale: 'en-US', routeEntry: { apiId: 'product', entry: route } });
  const resolved = indexResolved(content.data as never, out, reg);
  const props = canvasProps(tabs, { id: 'tabs-1', _v: 1, ...live }, resolved.get('tabs-1'), 'en-US');
  return renderToString(tabs.render(props as never) as never);
}

describe('detail template canvas (verify 9b)', () => {
  for (const [label, live] of [['no entry key', {}], ['entry: null (Puck default)', { entry: null }]] as const) {
    it(`${label}: the preview entry's data shows; another entry updates it`, async () => {
      const a = await canvasHtml(A, live);
      expect(a).toContain('Linen shirt');
      expect(a).not.toContain('Select an entry');
      expect(await canvasHtml(B, live)).toContain('Canvas tote');
    });
  }
});
