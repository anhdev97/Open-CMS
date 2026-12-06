const DEFAULT = '/admin';

export function sanitizeReturnTo(v: string | undefined): string {
  if (typeof v !== 'string' || !v.startsWith('/admin')) return DEFAULT;
  const next = v.charAt('/admin'.length);
  if (next !== '' && next !== '/' && next !== '?' && next !== '#') return DEFAULT;
  if (v.includes('\\') || v.includes('//')) return DEFAULT;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(v)) return DEFAULT;
  return v;
}

/**
 * Where the customer BFF may send the browser after sign-in: a local absolute path on this origin (no scheme,
 * no `//` or `\\` that a browser would read as another host, no control characters); anything else → `/`.
 */
export function sanitizeCustomerReturnTo(v: string | undefined): string {
  if (typeof v !== 'string' || !v.startsWith('/')) return '/';
  if (v.includes('\\') || v.includes('//')) return '/';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(v)) return '/';
  return v;
}
