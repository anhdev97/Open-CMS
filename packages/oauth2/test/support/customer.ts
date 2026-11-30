import { Body, Controller, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../../src/guard/public.decorator';
import { ProviderService } from '../../src/provider/provider.service';
import { CookieJar, startInteraction, type StartedInteraction, type StartInteractionOptions } from './interaction';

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
    const res = await cookies.fetch(next.toString());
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
