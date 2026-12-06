import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { IdentifierKind } from '../customers/identifier';

/** What the guard attaches as `request.customer` on a `@CustomerAuth()` route (spec goal 9). */
export interface RequestCustomer {
  id: string;
  name: string | null;
  identifiers: { id: string; kind: IdentifierKind; value: string; verified: boolean }[];
  /** How the request was authenticated: the site's `oc_customer` BFF cookie or an `Authorization: Bearer` token. */
  via: 'cookie' | 'bearer';
  /** The OAuth client the credential was issued to (`opencloudcms-storefront` for the cookie). */
  clientId: string;
}

export const CUSTOMER_AUTH_KEY = 'oauth2:customerAuth';

/**
 * The handler (or every handler of the class) is authenticated by the customer realm only: the `oc_customer`
 * cookie or a customer-realm bearer access token. An admin session never satisfies it, and a customer credential
 * never satisfies a route without it. Applies on any path, also outside `/api`. A method-level `@Public()` /
 * `@CustomerAuth()` overrides the class-level one.
 */
export const CustomerAuth = (): MethodDecorator & ClassDecorator => SetMetadata(CUSTOMER_AUTH_KEY, true);

/** `request.customer` as set by AuthGuard on a `@CustomerAuth()` route. */
export const CurrentCustomer = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestCustomer | undefined => ctx.switchToHttp().getRequest().customer,
);
