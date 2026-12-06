// Page lifecycle hooks of the website (page-actions goal 10): `createCmsPage({ pageHooks: definePageHooks({ ... }) })`.
import type { Customer } from '@opencloudcms/client';
import type { Locale } from '@opencloudcms/schema';
import type { Entry } from '../resolve';

/** The published page being rendered (as the public by-path API returns it). */
export type PageHookPage = { documentId: string; [key: string]: unknown };

export interface PageHookContext {
  /** The request path (`/products/shirt`). */
  path: string;
  locale: Locale;
  page: PageHookPage;
  /** Detail templates: the entry of the URL. */
  entry?: Entry;
  /** The signed-in customer (always set on `customer` pages: Access runs first), else `null`. */
  customer: Customer | null;
}

export type BeforeRenderResult = void | undefined | { redirect: string } | { notFound: true };

export interface PageHooks {
  /**
   * Runs on the server for every published page render, after the Access check and after the detail entry is
   * resolved, before rendering; never in the page editor or a draft preview. Return `{ notFound: true }` (404) or
   * `{ redirect }` (Next `redirect()`), or nothing to render the page.
   */
  beforeRender?(ctx: PageHookContext): BeforeRenderResult | Promise<BeforeRenderResult>;
}

/** Typed identity: `createCmsPage({ blocks, pageHooks: definePageHooks({ beforeRender }) })`. */
export function definePageHooks<T extends PageHooks>(hooks: T): T {
  return hooks;
}
