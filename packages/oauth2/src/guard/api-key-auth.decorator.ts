import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';

/** What the guard attaches as `request.apiKey` on an `@ApiKeyAuth()` route (spec 2026-12-06 Part 2). */
export interface RequestApiKey {
  id: string;
  allowPublish: boolean;
  allowDelete: boolean;
}

export const API_KEY_AUTH_KEY = 'oauth2:apiKeyAuth';

/**
 * The handler (or every handler of the class) is authenticated by a personal API key only
 * (`Authorization: Bearer occ_…`); an admin session never satisfies it, and an API key never satisfies a route
 * without it. A present `Origin` must be the public URL's. `request.user.permissions` is the user's current
 * permissions narrowed to the key's; `@RequirePermission` is checked against them. A method-level
 * `@Public()` / `@CustomerAuth()` / `@ApiKeyAuth()` overrides the class-level one.
 */
export const ApiKeyAuth = (): MethodDecorator & ClassDecorator => SetMetadata(API_KEY_AUTH_KEY, true);

/** `request.apiKey` as set by AuthGuard on an `@ApiKeyAuth()` route. */
export const CurrentApiKey = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestApiKey | undefined => ctx.switchToHttp().getRequest().apiKey,
);
