import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { CorsOriginsService } from './cors-origins.service';

export const CUSTOMER_CORS_METHODS = 'GET, POST, PATCH, DELETE, OPTIONS';
export const CORS_ALLOWED_HEADERS = 'Authorization, Content-Type';

type Handler = (req: Request, res: Response, next: NextFunction) => void;

const isProviderPath = (req: Request) => /^\/oauth2\//i.test(req.originalUrl ?? req.url);

/**
 * oidc-provider (mounted at /oauth2) runs its own CORS unless the answer already has `Access-Control-*` headers: it
 * echoes any Origin until the client is known (so every early error, e.g. an unknown client, would carry it). For an
 * origin that is not allowed here the answer must carry no CORS at all, so later `Access-Control-*` headers are dropped.
 */
function suppressCorsHeaders(res: Response): void {
  const set = res.setHeader.bind(res);
  res.setHeader = ((name: string, value: number | string | readonly string[]) =>
    /^access-control-/i.test(name) ? res : set(name, value)) as Response['setHeader'];
}

/**
 * CORS for the customer API and sign-in (`/oauth2/token`, `/oauth2/token/revocation`, `/oauth2/me`,
 * `/api/customer/**`, and core's `/api/store/**`): origins allowed with customer scope only. Never
 * `Access-Control-Allow-Credentials` (cross-origin calls carry a bearer token); always `Vary: Origin`.
 * A preflight is answered here with `204` (headers only for an allowed origin) and never reaches the route or
 * oidc-provider, whose own CORS would echo any origin. Other requests continue; a disallowed origin gets no CORS
 * headers, so the browser blocks the answer.
 */
export function customerCorsMiddleware(service: CorsOriginsService): Handler {
  return (req, res, next) => {
    res.vary('Origin');
    const raw = req.headers.origin;
    const origin = Array.isArray(raw) ? raw[0] : raw;
    const preflight = req.method === 'OPTIONS';
    const done = (allowed: boolean) => {
      if (!allowed) suppressCorsHeaders(res);
      if (allowed && origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', CUSTOMER_CORS_METHODS);
        res.setHeader('Access-Control-Allow-Headers', CORS_ALLOWED_HEADERS);
        res.setHeader('Access-Control-Max-Age', '600');
        // oidc-provider's 401s (userinfo, revocation) explain themselves in WWW-Authenticate.
        if (isProviderPath(req)) res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate');
      }
      if (preflight) {
        res.status(204).end();
        return;
      }
      next();
    };
    if (!origin) return done(false);
    service.allows(origin, 'customer').then(done, next);
  };
}

/** Nest form of `customerCorsMiddleware`, for `consumer.apply(CustomerCorsMiddleware)`. */
@Injectable()
export class CustomerCorsMiddleware implements NestMiddleware {
  private readonly handler: Handler;

  constructor(@Inject(CorsOriginsService) service: CorsOriginsService) {
    this.handler = customerCorsMiddleware(service);
  }

  use(req: Request, res: Response, next: NextFunction): void {
    this.handler(req, res, next);
  }
}
