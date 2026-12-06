import { cache, type ReactNode } from 'react';
import type { Metadata } from 'next';
import { cookies, draftMode, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Render } from '@puckeditor/core/rsc';
import { isApiError, utils, type Client, type Customer } from '@opencloudcms/client';
import { PAGE_API_ID, validatePageLayout, type Locale, type PageLayout, type StoredPageContent } from '@opencloudcms/schema';
import { composeWithBase, containsInteractive } from '../base-page';
import { isItem, isObj, mapData, mapSlots, readPageContent, type ItemFn } from '../content';
import { adminFetcher, apiClient, FetchError, publicFetcher, toFetchError } from '../fetchers';
import { toPuckConfig } from '../puck-config';
import { resolvePage, type ContentFetcher, type Entry } from '../resolve';
import { richTextFieldTransforms } from '../richtext-render';
import type { BlockRegistry, CustomFieldRenderers, DetailPaths, PuckConfig, PuckData } from '../types';
import { PreviewBar, type PreviewBarVariant } from './PreviewBar';
import { OverlayRouteWatcher } from './overlay-route-watcher';
import { ActionScope } from '../client/action-scope';
import { Welcome } from './Welcome';
import type { PageHooks } from './page-hooks';
import { CUSTOMER_COOKIE, PREVIEW_LOCALE_COOKIE, asLocale, copyLocale, isPagePath, resolveBaseUrl } from './shared';

export type CmsPageProps = { params: Promise<{ path?: string[] }> };

export type CreateCmsPageOptions = {
  blocks: BlockRegistry;
  /**
   * Loopback URL of the API. Default `http://127.0.0.1:${process.env.PORT ?? 4000}`.
   * Visitor credentials are forwarded to this URL: in draft mode the request cookies (the admin session); on the
   * published site the `oc_customer` cookie for `customer` (Access) pages and, with `pageHooks`, for the customer
   * lookup. So it must point at your own API (loopback or the site's own origin), never another host.
   */
  baseUrl?: string;
  /** Heading of the welcome page shown at `/` while no page is published there. */
  siteName?: string;
  /** Server hooks of published page renders (`definePageHooks`), page-actions goal 10. */
  pageHooks?: PageHooks;
};

type PageEntry = {
  documentId: string;
  locale?: unknown;
  title?: unknown;
  path?: unknown;
  seo?: unknown;
  content?: unknown;
  layout?: unknown;
  [key: string]: unknown;
};
type Bar = { variant: PreviewBarVariant; locale: Locale };
type Loaded =
  | {
      found: true;
      draft: boolean;
      entry: PageEntry;
      locale: Locale;
      defaultLocale: Locale;
      fetcher: ContentFetcher;
      /** API base URL and, in draft mode, the session cookie: the base page is fetched the same way as the page. */
      api: string;
      cookie?: string;
      bar?: Bar;
      /** Detail template responses: the entry of the URL, its type, and the detail paths (SEO, links). */
      route?: { apiId: string; entry: Entry; detailPaths?: DetailPaths };
    }
  /** `gated`: a `customer` page and no valid customer session (Access): redirected to sign-in. */
  | { found: false; draft: boolean; locale: Locale; bar?: Bar; gated?: true };

/** Puck's `Render` only uses component `render` and the field types (slots, richtext); the editor-only custom field UIs are never called. */
const NONE = (() => null) as never;
const RENDER_ONLY_FIELDS: CustomFieldRenderers = { link: NONE, image: NONE, entry: NONE, entries: NONE };

/** Unknown stored blocks render nothing; each name is logged once per process (spec §6.5). */
const warnedUnknown = new Set<string>();
function warnUnknownBlocks(data: PuckData, r: BlockRegistry): void {
  const visit: ItemFn = (item) => {
    if (!isItem(item)) return item;
    const def = r.get(item.type);
    if (!def) {
      if (!warnedUnknown.has(item.type)) {
        warnedUnknown.add(item.type);
        console.warn(`[OpenCloudCMS] Block "${item.type}" is stored in a page but not defined in the project blocks; it is not rendered.`);
      }
      return item;
    }
    mapSlots(def.fields, item.props, visit);
    return item;
  };
  mapData(data as unknown as Record<string, unknown>, visit);
}

/** Content stored in another format version is not rendered (the editor shows it read-only); logged once per page. */
const warnedMigration = new Set<string>();
function warnNeedsMigration(documentId: string, locale: Locale): void {
  const key = `${documentId}:${locale}`;
  if (warnedMigration.has(key)) return;
  warnedMigration.add(key);
  console.warn(
    `[OpenCloudCMS] Page ${documentId} (${locale}) is stored in another content format version and needs migration; its body is not rendered.`,
  );
}

/** A base page that cannot frame its pages: logged once per base id (or `default`) and reason per process. */
const warnedBase = new Set<string>();
function warnBase(id: string, why: string): void {
  const key = `${id}:${why}`;
  if (warnedBase.has(key)) return;
  warnedBase.add(key);
  console.warn(`[OpenCloudCMS] Cannot frame this page with base ${id} (${why}); the page is rendered without it.`);
}

/** How long the published site remembers that there is no default base page (saves a loopback 404 per request). */
const NO_DEFAULT_BASE_TTL_MS = 30_000;

/** Which base frames the page: `layout` null/absent or without `baseId` (`{ regions }`) → the default base, `baseId: null` → none. */
function baseIdOf(layout: unknown): string | null {
  if (layout == null || !validatePageLayout(layout).ok) return 'default';
  const { baseId } = layout as Exclude<PageLayout, null>;
  return baseId === undefined ? 'default' : baseId;
}

const EMPTY_CONTENT = (formatVersion: number): StoredPageContent => ({ format: 'puck', formatVersion, data: { root: { props: {} }, content: [] } });

/** `undefined` → `/`; anything that is not a valid page path → null (never sent to the API). */
function toPath(segments: string[] | undefined): string | null {
  const path = '/' + (segments ?? []).join('/');
  return isPagePath(path) ? path : null;
}

/** A JSON GET through the SDK client: the body on success, else the HTTP status and the API's `{ error }` body. */
type Got = { status: number; body: unknown };
async function getJson(api: Client, path: string, init: { noStore: boolean }): Promise<Got> {
  try {
    return { status: 200, body: await api.request('GET', path, init.noStore ? { cache: 'no-store' } : {}) };
  } catch (e) {
    if (isApiError(e) && e.status > 0) return { status: e.status, body: e.details ? { error: e.details } : null };
    throw toFetchError(e);
  }
}

function fail(what: string, g: Got): never {
  const b = g.body as { error?: { message?: string }; message?: string } | null;
  throw new FetchError(`OpenCloudCMS: ${what} failed with ${g.status}: ${b?.error?.message ?? b?.message ?? ''}`.trim(), g.status);
}

const entryOf = (g: Got): PageEntry | undefined => {
  const d = (g.body as { data?: unknown } | null)?.data;
  return isObj(d) ? (d as PageEntry) : undefined;
};

/**
 * A by-path detail response (`{ data: template, routeEntry, detail: { apiId } }`): its route entry; `null` when it is
 * a detail response without a usable entry (rendered as 404, never as the bare template); `undefined` for pages.
 */
function routeOf(g: Got): { apiId: string; entry: Entry } | null | undefined {
  const b = g.body as { routeEntry?: unknown; detail?: unknown } | null;
  if (!isObj(b) || (b.detail === undefined && b.routeEntry === undefined)) return undefined;
  const apiId = isObj(b.detail) && typeof b.detail.apiId === 'string' && b.detail.apiId ? b.detail.apiId : null;
  const entry = isObj(b.routeEntry) && typeof b.routeEntry.documentId === 'string' ? (b.routeEntry as Entry) : null;
  return apiId && entry ? { apiId, entry } : null;
}

/**
 * Detail paths for a detail response (links and SEO), read once: a failure only drops them, with a warning, and
 * `resolvePage` is told not to read them again (`detailPathsTried`).
 */
async function withDetailPaths(route: { apiId: string; entry: Entry }, fetcher: ContentFetcher): Promise<NonNullable<Extract<Loaded, { found: true }>['route']>> {
  let detailPaths: DetailPaths | undefined;
  try {
    const d = fetcher.detailPaths ? await fetcher.detailPaths() : undefined;
    detailPaths = isObj(d) ? (d as DetailPaths) : undefined;
  } catch (err) {
    console.warn(`[opencloudcms] loading detail paths failed, rendering without them: ${err instanceof Error ? err.message : String(err)}`);
    detailPaths = undefined;
  }
  return { ...route, ...(detailPaths ? { detailPaths } : {}) };
}

const SEO_SKIP = new Set(['documentId', 'id', 'locale', 'status', 'createdAt', 'updatedAt', 'publishedAt']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
const DESCRIPTION_KEYS = ['description', 'summary', 'excerpt', 'intro'];
const DESCRIPTION_MAX = 160;
/** Enum-like values (`in-stock`, `draft`, `size_xl`): never a description. */
const ENUM_LIKE_RE = /^[a-z0-9_-]+$/;

/** Plain text of a string value (tags removed, whitespace collapsed). */
const plain = (v: string): string => v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * SEO defaults of a detail page from its entry (spec §3): the title field (`title`, else `name`, else the first text
 * value) and the first text field after it (`description`/`summary`/`excerpt`/`intro` first), cut to 160 characters.
 * Ids, dates, URLs and slugs are not text: the type's slug field (`slugField`, unknown when the detail paths could not
 * be read), any field named `slug`, and any value equal to the slug. A description is never enum-like (`in-stock`).
 */
function entrySeo(entry: Entry, slugField: string | undefined): { title?: string; description?: string } {
  const slugKeys = new Set(['slug', ...(slugField ? [slugField] : [])]);
  const slugValues = new Set([...slugKeys].map((k) => entry[k]).filter((v): v is string => typeof v === 'string' && v !== ''));
  const texts = Object.entries(entry).filter(
    ([k, v]) =>
      !SEO_SKIP.has(k) && !slugKeys.has(k) && typeof v === 'string' && plain(v) && !slugValues.has(v) && !UUID_RE.test(v)
      && !ISO_DATE_RE.test(v) && !/^(https?:|\/)/i.test(v),
  ) as [string, string][];
  const titleKey = ['title', 'name'].find((k) => texts.some(([t]) => t === k)) ?? texts[0]?.[0];
  const title = titleKey ? plain(entry[titleKey] as string) : undefined;
  const prose = texts.filter(([k, v]) => k !== titleKey && !ENUM_LIKE_RE.test(plain(v)));
  const descKey = DESCRIPTION_KEYS.find((k) => prose.some(([t]) => t === k)) ?? prose[0]?.[0];
  let description = descKey ? plain(entry[descKey] as string) : undefined;
  if (description && description.length > DESCRIPTION_MAX) {
    const cut = description.slice(0, DESCRIPTION_MAX - 1);
    description = `${cut.slice(0, cut.lastIndexOf(' ') > 80 ? cut.lastIndexOf(' ') : cut.length)}…`;
  }
  return { title, description };
}

/** `{field}` placeholders of a template's SEO text filled from the entry (strings and numbers; others empty). */
function fillSeo(template: string, entry: Entry): string {
  return template
    .replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, k: string) => {
      const v = entry[k];
      return typeof v === 'string' ? plain(v) : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** The public by-path answer for a `customer` page without a valid customer session: `{ access: 'customer' }`. */
const isGated = (g: Got): boolean => {
  const b = g.body as Record<string, unknown> | null;
  return g.status === 200 && isObj(b) && b.access === 'customer' && b.data === undefined;
};

/**
 * The visitor's `oc_customer` cookie pair exactly as sent (`oc_customer=<value>`), else undefined. Only this cookie is
 * ever forwarded on the published site: never the admin session or anything else.
 */
function customerCookieOf(header: string | null): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const pair = part.trim();
    if (pair.startsWith(`${CUSTOMER_COOKIE}=`) && pair.length > CUSTOMER_COOKIE.length + 1) return pair;
  }
  return undefined;
}

/** Sign-in route with the page as `returnTo` (Access). */
const signInUrl = (path: string): string => `/api/customer/auth/login?returnTo=${encodeURIComponent(utils.safeReturnTo(path))}`;

const byPathUrl = (prefix: string, path: string, locale?: Locale): string => {
  const qs = new URLSearchParams({ path });
  if (locale) qs.set('locale', locale);
  return `${prefix}/${PAGE_API_ID}/by-path?${qs}`;
};

/**
 * Website renderer for `app/(site)/[[...path]]/page.tsx` (spec §8.2 step 3–5, §10).
 * - Draft mode off: the published page of the default locale from the public API (`/` without a page → welcome page,
 *   any other missing path → `notFound()`).
 * - Draft mode on: the admin API with the request's session cookie, in the preview locale, data blocks resolved with
 *   the same session (drafts of entries); every fetch is `no-store`. If the admin API says 401/403, the published page
 *   is rendered with the "session expired" bar: a draft is never shown without a valid session.
 * - Entry detail URLs (spec §3): by-path answers with the detail template and `routeEntry`; the template renders with
 *   that entry (empty single-entry blocks of its type), SEO defaults come from the entry, a miss is `notFound()`. The
 *   fetches and cache rules are the same as for pages.
 */
export function createCmsPage(o: CreateCmsPageOptions): {
  Page(props: CmsPageProps): Promise<ReactNode>;
  generateMetadata(props: CmsPageProps): Promise<Metadata>;
} {
  const configs = new Map<Locale, PuckConfig>();
  const configFor = (locale: Locale): PuckConfig => {
    let c = configs.get(locale);
    if (!c) configs.set(locale, (c = toPuckConfig(o.blocks, { locale, customFields: RENDER_ONLY_FIELDS })));
    return c;
  };

  async function loadPublic(base: string, path: string, acceptLanguage: string | null, cookieHeader: string | null): Promise<Loaded> {
    // No locale: the API answers in the default locale, the only one served publicly (spec §7). Anonymous first, so
    // public pages keep their caching; only a `customer` page is asked again with the visitor's `oc_customer`, never
    // cached (page-actions goal 10).
    let g = await getJson(apiClient(base), byPathUrl('/api/content', path), { noStore: false });
    if (isGated(g)) {
      const gated = { found: false as const, draft: false, locale: copyLocale(acceptLanguage), gated: true as const };
      const cookie = customerCookieOf(cookieHeader);
      if (!cookie) return gated;
      g = await getJson(apiClient(base, { cookie }), byPathUrl('/api/content', path), { noStore: true });
      if (isGated(g)) return gated;
    }
    if (g.status === 404) return { found: false, draft: false, locale: copyLocale(acceptLanguage) };
    const entry = g.status === 200 ? entryOf(g) : undefined;
    const locale = asLocale(entry?.locale);
    if (!entry || !locale) fail(`GET page ${path}`, g);
    const route = routeOf(g);
    if (route === null) return { found: false, draft: false, locale: copyLocale(acceptLanguage) };
    const fetcher = publicFetcher(base);
    return {
      found: true,
      draft: false,
      entry,
      locale,
      defaultLocale: locale,
      fetcher,
      api: base,
      ...(route ? { route: await withDetailPaths(route, fetcher) } : {}),
    };
  }

  /** `null` = the session is missing, expired or lacks `content.read`. */
  async function loadDraft(base: string, path: string, cookie: string): Promise<Loaded | null> {
    const api = apiClient(base, { cookie });
    const opts = { noStore: true };
    const meta = await getJson(api, '/api/admin/meta', opts);
    if (meta.status === 401 || meta.status === 403) return null;
    const m = meta.body as { defaultLocale?: unknown; locales?: unknown } | null;
    const defaultLocale = asLocale(m?.defaultLocale);
    if (meta.status !== 200 || !defaultLocale) fail('GET /api/admin/meta', meta);
    const enabled = Array.isArray(m?.locales) ? m.locales.filter((l): l is Locale => asLocale(l) !== undefined) : [];
    const wanted = asLocale((await cookies()).get(PREVIEW_LOCALE_COOKIE)?.value);
    const locale = wanted && enabled.includes(wanted) ? wanted : defaultLocale;
    const bar: Bar = { variant: 'draft', locale };

    const g = await getJson(api, byPathUrl('/api/admin/content', path, locale), opts);
    if (g.status === 401 || g.status === 403) return null;
    if (g.status === 404) return { found: false, draft: true, locale, bar };
    const entry = g.status === 200 ? entryOf(g) : undefined;
    if (!entry) fail(`GET draft page ${path}`, g);
    const route = routeOf(g);
    if (route === null) return { found: false, draft: true, locale, bar };
    const fetcher = adminFetcher(base, { cookie });
    return {
      found: true,
      draft: true,
      entry,
      locale,
      defaultLocale,
      fetcher,
      api: base,
      cookie,
      bar,
      ...(route ? { route: await withDetailPaths(route, fetcher) } : {}),
    };
  }

  async function load(path: string): Promise<Loaded> {
    const base = resolveBaseUrl(o.baseUrl);
    const h = await headers();
    const acceptLanguage = h.get('accept-language');
    if ((await draftMode()).isEnabled) {
      const draft = await loadDraft(base, path, h.get('cookie') ?? '');
      if (draft) return draft;
      const published = await loadPublic(base, path, acceptLanguage, h.get('cookie'));
      return { ...published, bar: { variant: 'expired', locale: copyLocale(acceptLanguage) } };
    }
    return loadPublic(base, path, acceptLanguage, h.get('cookie'));
  }

  /** The visitor's customer for page hooks: `null` without an `oc_customer` cookie (no lookup) or a valid session. */
  async function customerOf(base: string): Promise<Customer | null> {
    const cookie = customerCookieOf((await headers()).get('cookie'));
    if (!cookie) return null;
    try {
      return await apiClient(base, { cookie }).request<Customer>('GET', '/api/customer/auth/me', { cache: 'no-store' });
    } catch (e) {
      // Signed out / expired (401) or the storefront is off (404): no customer.
      if (isApiError(e) && (e.status === 401 || e.status === 404)) return null;
      throw toFetchError(e);
    }
  }

  /**
   * Load → Access (`customer` page without a session: `redirect` to sign-in) → detail entry (in the load) →
   * `beforeRender` (published renders only: never in draft mode, the editor's preview) → the loaded page.
   */
  async function prepare(path: string): Promise<Loaded> {
    const r = await load(path);
    if (!r.found) {
      if (r.gated) redirect(signInUrl(path));
      return r;
    }
    const beforeRender = o.pageHooks?.beforeRender;
    if (r.draft || !beforeRender) return r;
    const out = await beforeRender({
      path,
      locale: r.locale,
      page: r.entry,
      ...(r.route ? { entry: r.route.entry } : {}),
      customer: await customerOf(resolveBaseUrl(o.baseUrl)),
    });
    const decision = (isObj(out) ? out : {}) as { notFound?: unknown; redirect?: unknown };
    if (decision.notFound === true) notFound();
    if (typeof decision.redirect === 'string') redirect(decision.redirect);
    return r;
  }
  // Per request (React server `cache`): generateMetadata and Page share one load and one hook call.
  const loadOnce = cache(prepare);
  /** API base URL → time until which the published site skips `base?id=default` (no default base page). */
  const noDefaultBaseUntil = new Map<string, number>();

  /**
   * Stored content of the base page `id` (a document id or `default`) in `locale` (the API falls back to the default
   * locale): published, or with `cookie` the draft (same session as the page). `null` when there is none or it cannot
   * be used: a missing default base is silent, anything else is logged once.
   */
  async function loadBase(api: string, id: string, locale: Locale, cookie: string | undefined): Promise<StoredPageContent | null> {
    const draft = cookie !== undefined;
    const memo = !draft && id === 'default';
    if (memo && (noDefaultBaseUntil.get(api) ?? 0) > Date.now()) return null;
    const qs = new URLSearchParams({ id, locale });
    let g: Got;
    try {
      g = await getJson(apiClient(api, { cookie }), `${draft ? '/api/admin/content' : '/api/content'}/${PAGE_API_ID}/base?${qs}`, { noStore: draft });
    } catch (e) {
      warnBase(id, `it could not be loaded: ${(e as Error).message}`);
      return null;
    }
    if (g.status === 404 && id === 'default') {
      if (memo) noDefaultBaseUntil.set(api, Date.now() + NO_DEFAULT_BASE_TTL_MS);
      return null;
    }
    if (memo) noDefaultBaseUntil.delete(api);
    if (g.status === 404) {
      warnBase(id, draft ? 'it does not exist' : 'it does not exist or is not published');
      return null;
    }
    const entry = g.status === 200 ? entryOf(g) : undefined;
    if (!entry) {
      warnBase(id, `it could not be loaded: status ${g.status}`);
      return null;
    }
    const read = readPageContent(entry.content ?? null, o.blocks);
    if (read.status !== 'ok') {
      warnBase(id, read.status === 'empty' ? 'it has no content' : 'it is stored in another content format version and needs migration');
      return null;
    }
    return entry.content as StoredPageContent;
  }
  const loadBaseOnce = cache(loadBase);

  async function Page({ params }: CmsPageProps): Promise<ReactNode> {
    // Always rendered per request: the page is data, and draft mode / sessions are checked on every request.
    await connection();
    const path = toPath((await params).path);
    if (!path) notFound();
    const r = await loadOnce(path);
    const bar = r.bar ? <PreviewBar variant={r.bar.variant} locale={r.bar.locale} path={path} /> : null;
    if (!r.found) {
      if (path !== '/') notFound();
      return (
        <>
          <Welcome locale={r.locale} siteName={o.siteName} />
          {bar}
        </>
      );
    }
    let body: ReactNode = null;
    if (readPageContent(r.entry.content ?? null, o.blocks).status === 'needs-migration') {
      warnNeedsMigration(r.entry.documentId, r.locale);
    } else {
      let content = (r.entry.content ?? null) as StoredPageContent;
      const baseId = baseIdOf(r.entry.layout);
      const base = baseId ? await loadBaseOnce(r.api, baseId, r.locale, r.cookie) : null;
      if (base && baseId) {
        const own = isObj(content) && Object.keys(content).length ? content : EMPTY_CONTENT(base.formatVersion);
        const composed = composeWithBase(base, own, r.entry.layout as PageLayout, o.blocks);
        // Not one layout block at the base root, or a content format mismatch.
        if (composed === own) warnBase(baseId, 'its content is not one layout block in this content format');
        else content = composed;
      }
      // Data blocks of the base regions and of the page are resolved together.
      // Detail templates: single-entry blocks of the route type show the route entry (spec §3).
      const data = await resolvePage(content, o.blocks, r.fetcher, {
        locale: r.locale,
        defaultLocale: r.defaultLocale,
        ...(r.route ? { routeEntry: { apiId: r.route.apiId, entry: r.route.entry } } : {}),
        ...(r.route?.detailPaths ? { detailPaths: r.route.detailPaths } : {}),
        // Detail responses read the detail paths once (`withDetailPaths`); after a failure they are not read again.
        ...(r.route ? { detailPathsTried: true } : {}),
      });
      warnUnknownBlocks(data, o.blocks);
      // Page actions (goals 5, 11): triggers send this page's id and locale; in draft preview (any preview bar,
      // also an expired session) only `previewSafe` actions run. On a detail template, `entryRef` params bound to the
      // current entry send the route entry's id.
      const routeEntryId = typeof r.route?.entry.documentId === 'string' ? r.route.entry.documentId : undefined;
      body = (
        <ActionScope mode={r.bar ? 'preview' : 'live'} page={{ documentId: r.entry.documentId, locale: r.locale }} entry={routeEntryId}>
          <Render config={configFor(r.locale)} data={data} fieldTransforms={richTextFieldTransforms} />
          {containsInteractive(data, o.blocks) ? <OverlayRouteWatcher /> : null}
        </ActionScope>
      );
    }
    return (
      <>
        <main data-opencloudcms-site="" lang={r.locale}>
          {body}
        </main>
        {bar}
      </>
    );
  }

  async function generateMetadata({ params }: CmsPageProps): Promise<Metadata> {
    const path = toPath((await params).path);
    if (!path) return {};
    const r = await loadOnce(path);
    const noindexDraft = { index: false, follow: false };
    if (!r.found) return r.draft ? { robots: noindexDraft } : {};
    const seo = isObj(r.entry.seo) ? r.entry.seo : {};
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
    const meta: Metadata = {};
    let title = str(seo.title) ?? str(r.entry.title);
    let description = str(seo.description);
    if (r.route) {
      // Detail pages: the template's SEO texts with `{field}` filled from the entry, else the entry's own title and
      // description; the template title is only the last resort.
      const own = entrySeo(r.route.entry, r.route.detailPaths?.[r.route.apiId]?.slugField);
      const fill = (v: unknown) => (str(v) ? str(fillSeo(v as string, r.route!.entry)) : undefined);
      title = fill(seo.title) ?? own.title ?? str(r.entry.title);
      description = fill(seo.description) ?? own.description;
    }
    if (title) meta.title = title;
    if (description) meta.description = description;
    const image = str(seo.image) ?? (isObj(seo.image) ? str(seo.image.src) : undefined);
    if (image) meta.openGraph = { images: [image] };
    if (r.draft) meta.robots = noindexDraft;
    else if (seo.noindex === true) meta.robots = { index: false };
    return meta;
  }

  return { Page, generateMetadata };
}
