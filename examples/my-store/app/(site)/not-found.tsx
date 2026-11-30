// 404 of the website: any path without a page, an unknown or unpublished entry detail URL (/products/<slug>), or a
// path the site layout cannot serve. Rendered inside app/(site)/layout.tsx (theme colors and storefront typography);
// placeholder copy in the default locale.
import Link from 'next/link';

export default function NotFound() {
  return (
    <main
      className="flex min-h-[70vh] flex-col items-start justify-center gap-6 bg-(--ocms-color-surface) px-[5%] py-16 text-(--ocms-color-ink)"
    >
      <p className="text-sm font-semibold uppercase tracking-widest text-(--ocms-color-accent)">404</p>
      <h1 className="break-words">Page not found</h1>
      <p className="text-lg">The page you are looking for does not exist, has moved or is no longer available.</p>
      <div className="flex flex-wrap gap-3">
        <Link
          href="/"
          className="inline-flex items-center rounded-md bg-(--ocms-color-accent) px-5 py-2.5 font-medium text-(--ocms-color-accent-ink) hover:opacity-90"
        >
          Back to the home page
        </Link>
        <Link
          href="/shop"
          className="inline-flex items-center rounded-md border border-(--ocms-color-line) px-5 py-2.5 font-medium hover:bg-(--ocms-color-feature)"
        >
          Browse the shop
        </Link>
      </div>
    </main>
  );
}
