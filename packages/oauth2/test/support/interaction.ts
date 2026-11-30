import { createHash, randomBytes } from 'node:crypto';

type Cookie = { name: string; value: string; path: string };

/**
 * Minimal path-aware cookie jar (single host). It honours `Path` like a browser does, so a cookie the
 * provider scopes to e.g. `/oauth2/auth/<uid>` is not sent to `/oauth2/interaction/<uid>`.
 */
export class CookieJar {
  private readonly cookies = new Map<string, Cookie>();

  store(res: Response, requestUrl: string): void {
    const reqPath = new URL(requestUrl).pathname;
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';').map((p) => p.trim());
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      let path = reqPath.slice(0, reqPath.lastIndexOf('/')) || '/';
      let expired = value === '';
      for (const a of attrs) {
        const [k, v = ''] = a.split('=');
        const key = k.toLowerCase();
        if (key === 'path') path = v || '/';
        if (key === 'max-age' && Number(v) <= 0) expired = true;
        if (key === 'expires' && new Date(v).getTime() < Date.now()) expired = true;
      }
      const id = `${name}\u0000${path}`;
      if (expired) this.cookies.delete(id);
      else this.cookies.set(id, { name, value, path });
    }
  }

  header(url: string): string {
    const p = new URL(url).pathname;
    return [...this.cookies.values()]
      .filter((c) => p === c.path || p.startsWith(c.path.endsWith('/') ? c.path : `${c.path}/`))
      .sort((a, b) => b.path.length - a.path.length)
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  }

  /** fetch with the jar's cookies, `redirect: 'manual'`, storing any Set-Cookie of the response. */
  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    const cookie = this.header(url);
    if (cookie) headers.set('cookie', cookie);
    const res = await fetch(url, { ...init, headers, redirect: 'manual' });
    this.store(res, url);
    return res;
  }
}

export interface StartedInteraction {
  uid: string;
  cookies: CookieJar;
  verifier: string;
  state: string;
  nonce: string;
}

const b64url = (b: Buffer) => b.toString('base64url');

export interface StartInteractionOptions {
  loginHint?: string;
  /** Default `opencloudcms-admin`. */
  clientId?: string;
  /** Default: the admin BFF callback `${url}/api/auth/callback`. */
  redirectUri?: string;
  /** Default `openid profile email offline_access`. */
  scope?: string;
  /** Path the provider must redirect to; default `/admin/login` for the admin client, `/account/login` otherwise. */
  loginPath?: string;
  /** Reuse a browser (e.g. one that already signed in); default a fresh jar. */
  cookies?: CookieJar;
  prompt?: string;
}

/**
 * Starts an authorization request (PKCE S256, default client opencloudcms-admin) and returns the
 * interaction uid. Throws unless the provider redirects to the client's login page.
 */
export async function startInteraction(url: string, opts: StartInteractionOptions = {}): Promise<StartedInteraction> {
  const clientId = opts.clientId ?? 'opencloudcms-admin';
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const state = b64url(randomBytes(16));
  const nonce = b64url(randomBytes(16));
  const q = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    scope: opts.scope ?? 'openid profile email offline_access',
    redirect_uri: opts.redirectUri ?? `${url}/api/auth/callback`,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    nonce,
  });
  if (opts.loginHint) q.set('login_hint', opts.loginHint);
  if (opts.prompt) q.set('prompt', opts.prompt);
  const cookies = opts.cookies ?? new CookieJar();
  const res = await cookies.fetch(`${url}/oauth2/auth?${q}`);
  const location = res.headers.get('location');
  if (res.status < 300 || res.status >= 400 || !location) {
    throw new Error(`expected a redirect from /oauth2/auth, got ${res.status}: ${await res.text()}`);
  }
  const loc = new URL(location, url);
  const uid = loc.searchParams.get('uid');
  const loginPath = opts.loginPath ?? (clientId === 'opencloudcms-admin' ? '/admin/login' : '/account/login');
  if (loc.pathname !== loginPath || !uid) throw new Error(`unexpected interaction redirect ${location}`);
  return { uid, cookies, verifier, state, nonce };
}

/**
 * Follows provider redirects from `redirectTo` (manually, with the jar) until the Location points at the
 * BFF callback (or `callback`), then returns its code/state. Throws on any non-redirect or on a redirect elsewhere
 * that does not continue inside the provider.
 */
export async function followToCode(
  url: string,
  redirectTo: string,
  cookies: CookieJar,
  callback = `${url}/api/auth/callback`,
): Promise<{ code: string; state: string | null; location: string }> {
  let next = new URL(redirectTo, url).toString();
  for (let hop = 0; hop < 10; hop++) {
    if (next.startsWith(callback)) {
      const u = new URL(next);
      const code = u.searchParams.get('code');
      if (!code) throw new Error(`callback without code: ${next}`);
      return { code, state: u.searchParams.get('state'), location: next };
    }
    if (!next.startsWith(`${url}/oauth2/`)) throw new Error(`redirected outside the provider: ${next}`);
    const res = await submitAutoForms(next, await cookies.fetch(next), cookies);
    const location = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !location) {
      throw new Error(`expected a redirect from ${next}, got ${res.status}: ${await res.text()}`);
    }
    next = new URL(location, next).toString();
  }
  throw new Error('too many redirects');
}

const decodeHtml = (v: string) =>
  v.replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * When the provider answers with its auto-submitting `form_post` page (v9 resume switching the browser's account:
 * POST to `/oauth2/session/end/confirm` with `logout=yes`), submits it like a browser would and returns that
 * answer instead. Any other response is returned unchanged (its body unread).
 */
export async function submitAutoForms(requestUrl: string, res: Response, cookies: CookieJar): Promise<Response> {
  for (let i = 0; i < 3 && res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/html'); i++) {
    const html = await res.text();
    const form = /<form method="post" action="([^"]+)">/.exec(html);
    if (!form) throw new Error(`unexpected HTML from ${requestUrl}: ${html.slice(0, 200)}`);
    const action = new URL(decodeHtml(form[1]!), requestUrl).toString();
    const body = new URLSearchParams();
    for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"\/>/g)) body.set(decodeHtml(m[1]!), decodeHtml(m[2]!));
    res = await cookies.fetch(action, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: new URL(action).origin },
      body,
    });
    requestUrl = action;
  }
  return res;
}
