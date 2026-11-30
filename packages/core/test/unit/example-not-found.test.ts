// my-store 404 (verify obs. E): a styled not-found page in the site layout with a link home.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import NotFound from '../../../../examples/my-store/app/(site)/not-found';

describe('my-store not-found page', () => {
  it('renders a heading, theme colors and a link to the home page', () => {
    const html = renderToStaticMarkup(createElement(NotFound));
    expect(html).toContain('<h1');
    expect(html).toContain('Page not found');
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>Back to the home page<\/a>/);
    expect(html).toContain('bg-(--ocms-color-surface)');
  });
});
