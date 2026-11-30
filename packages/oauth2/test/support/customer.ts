import { Body, Controller, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../../src/guard/public.decorator';
import { ProviderService } from '../../src/provider/provider.service';
import type { Kysely } from 'kysely';
import type { AuthTables } from '../../src/db/types';
import { normalizeIdentifier } from '../../src/customers/identifier';
import { CookieJar, followToCode, startInteraction, submitAutoForms, type StartedInteraction, type StartInteractionOptions } from './interaction';

export const STOREFRONT = 'opencloudcms-storefront';
export const STOREFRONT_MOBILE = 'opencloudcms-storefront-mobile';
export const STOREFRONT_WEB = 'opencloudcms-storefront-web';
export const CUSTOMER_SCOPE = 'openid profile email phone offline_access';

/**
 * Test-only stand-in for Task 8's customer interaction routes: finishes the interaction bound to the
 * request's `_interaction` cookie with `{ login: { accountId, amr } }` (Ruling R2) and returns the resume URL.
 * Mount it with `createTestApp(env, { controllers: [TestCustomerLoginController] })`.
 */
@Public()
@Controller('__test/customer-login')
export class TestCustomerLoginController {
  constructor(@Inject(ProviderService) private readonly providers: ProviderService) {}

  @Post(':uid')
  @HttpCode(200)
  async finish(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('uid') uid: string,
    @Body() body: { accountId: string; amr?: string[] },
  ): Promise<{ redirectTo: string }> {
    const details = await this.providers.provider.interactionDetails(req, res);
    if (details.uid !== uid) throw new Error('interaction mismatch');
    const redirectTo = await this.providers.provider.interactionResult(
      req,
      res,
      { login: { accountId: body.accountId, amr: body.amr ?? ['otp'] } },
      { mergeWithLastSubmission: false },
    );
    return { redirectTo };
  }
}

/** startInteraction for the storefront BFF client (customer scopes, `/account/login`). */
export function startCustomerInteraction(url: string, opts: StartInteractionOptions = {}): Promise<StartedInteraction> {
  return startInteraction(url, {
    clientId: STOREFRONT,
    redirectUri: `${url}/api/customer/auth/callback`,
    scope: CUSTOMER_SCOPE,
    ...opts,
  });
}

/** Finishes `started` as `accountId` through TestCustomerLoginController; returns the provider resume URL. */
export async function finishCustomerLogin(
  url: string,
  started: StartedInteraction,
  accountId: string,
  amr: string[] = ['otp'],
): Promise<string> {
  // The `_interaction` cookie is scoped to /oauth2/interaction; send it to the test route explicitly.
  const cookie = started.cookies.header(`${url}/oauth2/interaction/${started.uid}`);
  const res = await fetch(`${url}/__test/customer-login/${started.uid}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ accountId, amr }),
  });
  if (res.status !== 200) throw new Error(`finishCustomerLogin ${res.status}: ${await res.text()}`);
  return new URL(((await res.json()) as { redirectTo: string }).redirectTo, url).toString();
}

/**
 * Follows redirects inside the provider until one leaves `/oauth2/` (login page, client callback, …) and
 * returns that location. Throws on a non-redirect answer.
 */
export async function followUntilOutside(url: string, start: string, cookies: CookieJar): Promise<URL> {
  let next = new URL(start, url);
  for (let hop = 0; hop < 10; hop++) {
    if (next.origin !== new URL(url).origin || !next.pathname.startsWith('/oauth2/')) return next;
    const res = await submitAutoForms(next.toString(), await cookies.fetch(next.toString()), cookies);
    const location = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !location) {
      throw new Error(`expected a redirect from ${next}, got ${res.status}: ${await res.text()}`);
    }
    next = new URL(location, next);
  }
  throw new Error('too many redirects');
}

/** POST /oauth2/token (authorization_code or refresh_token). `secret` → client_secret_basic, else public client. */
export async function tokenRequest(
  url: string,
  clientId: string,
  params: Record<string, string>,
  secret?: string,
): Promise<{ status: number; body: Record<string, any> }> {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  const form = new URLSearchParams(params);
  if (secret) headers.authorization = 'Basic ' + Buffer.from(`${clientId}:${secret}`).toString('base64');
  else form.set('client_id', clientId);
  const res = await fetch(`${url}/oauth2/token`, { method: 'POST', headers, body: form });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

export function decodeJwt(jwt: string): Record<string, any> {
  return JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString('utf8'));
}

/** POSTs JSON to a customer interaction route (`/oauth2/interaction/<uid>/customer/<path>`) with the browser's cookies. */
export async function customerInteractionPost(
  url: string,
  started: StartedInteraction,
  path: 'otp' | 'otp/verify' | 'password',
  body: unknown,
  opts: { origin?: string | null; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: Headers; body: any }> {
  const origin = opts.origin === undefined ? url : opts.origin;
  const res = await started.cookies.fetch(`${url}/oauth2/interaction/${started.uid}/customer/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), ...opts.headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
}

/** Waits until the background OTP send stored a live (unconsumed) code of `purpose` (default login) for `identifier`. */
export async function waitForOtp(
  db: Kysely<AuthTables>,
  identifier: string,
  region = 'VN',
  ms = 3000,
  purpose: 'login' | 'reset' | 'verify' = 'login',
): Promise<void> {
  const id = normalizeIdentifier(identifier, region);
  if (!id) throw new Error(`invalid identifier ${identifier}`);
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const row = await db
      .selectFrom('auth_customer_otps')
      .select('id')
      .where('kind', '=', id.kind)
      .where('value', '=', id.value)
      .where('purpose', '=', purpose)
      .where('consumed_at', 'is', null)
      .executeTakeFirst();
    if (row) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`no OTP stored for ${identifier}`);
}

/**
 * Drives OTP sign-in through the real customer interaction routes: `POST …/customer/otp`, waits for the stored code,
 * `POST …/customer/otp/verify`. Needs an app whose OTP generator always yields `code` (e.g. `FixedOtpGenerator('123456')`).
 * Returns the provider resume URL (absolute).
 */
export async function customerOtpSignIn(
  t: { url: string; db: Kysely<AuthTables> },
  started: StartedInteraction,
  identifier: string,
  opts: { code?: string; name?: string; region?: string } = {},
): Promise<string> {
  const sent = await customerInteractionPost(t.url, started, 'otp', { identifier });
  if (sent.status !== 202) throw new Error(`customer otp ${sent.status}: ${JSON.stringify(sent.body)}`);
  await waitForOtp(t.db, identifier, opts.region);
  const body: Record<string, string> = { identifier, code: opts.code ?? '123456' };
  if (opts.name !== undefined) body.name = opts.name;
  const res = await customerInteractionPost(t.url, started, 'otp/verify', body);
  if (res.status !== 200) throw new Error(`customer otp verify ${res.status}: ${JSON.stringify(res.body)}`);
  return new URL(res.body.redirectTo, t.url).toString();
}

export interface CustomerLoginResult {
  /** The browser: holds `oc_customer` (and the provider's own cookies) after a successful sign-in. */
  cookies: CookieJar;
  /** Value of the `oc_customer` cookie set by the callback (undefined if none was set). */
  sessionCookie?: string;
  /** Set-Cookie lines of the callback response. */
  callbackSetCookies: string[];
  /** Location of the callback's 302. */
  finalLocation: string;
}

/**
 * Drives the site's customer BFF like a browser: `GET /api/customer/auth/login` → `/oauth2/auth` → `/account/login?uid`
 * → OTP sign-in through the real interaction routes (`code`, default `123456`: needs `FixedOtpGenerator`) or, with
 * `opts.password`, password sign-in → provider resume redirects → `GET /api/customer/auth/callback`.
 * `opts.cookies` reuses a browser (switching accounts there makes the provider answer with an auto-submitting
 * logout form, which is followed).
 */
export async function customerLogin(
  t: { url: string; db: Kysely<AuthTables> },
  identifier: string,
  opts: { returnTo?: string; cookies?: CookieJar; password?: string; code?: string; name?: string } = {},
): Promise<CustomerLoginResult> {
  const cookies = opts.cookies ?? new CookieJar();
  const q = opts.returnTo !== undefined ? `?${new URLSearchParams({ returnTo: opts.returnTo })}` : '';
  const login = await cookies.fetch(`${t.url}/api/customer/auth/login${q}`);
  const authUrl = login.headers.get('location');
  if (login.status !== 302 || !authUrl) throw new Error(`customer login ${login.status}: ${await login.text()}`);
  const toLogin = await cookies.fetch(new URL(authUrl, t.url).toString());
  const loc = new URL(toLogin.headers.get('location') ?? '', t.url);
  const uid = loc.searchParams.get('uid');
  if (!uid) throw new Error(`unexpected authorize answer ${toLogin.status} ${loc}`);
  const started: StartedInteraction = { uid, cookies, verifier: '', state: '', nonce: '' };

  let resume: string;
  if (opts.password !== undefined) {
    const res = await customerInteractionPost(t.url, started, 'password', { identifier, password: opts.password });
    if (res.status !== 200) throw new Error(`customer password ${res.status}: ${JSON.stringify(res.body)}`);
    resume = new URL(res.body.redirectTo, t.url).toString();
  } else {
    resume = await customerOtpSignIn(t, started, identifier, { code: opts.code, name: opts.name });
  }
  const { location } = await followToCode(t.url, resume, cookies, `${t.url}/api/customer/auth/callback`);
  const cb = await cookies.fetch(location);
  const callbackSetCookies = cb.headers.getSetCookie();
  const line = callbackSetCookies.find((l) => l.startsWith('oc_customer='));
  const sessionCookie = line ? line.split(';')[0]!.slice('oc_customer='.length) || undefined : undefined;
  return { cookies, sessionCookie, callbackSetCookies, finalLocation: cb.headers.get('location') ?? '' };
}
