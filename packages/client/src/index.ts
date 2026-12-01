// Full build (`import` / `require`): everything, React hooks included once they exist. The Next server helpers are
// stubs here (they throw when called); the `react-server` build (server.ts) has the real ones.
import { createClient as createDefaultClient } from './core/client.js';
import { setDefaultClientFactory as setFactory } from './core/default-client.js';

// Browser / default build: content entries without a bound client use the same-origin cookie client.
setFactory(() => createDefaultClient());

export { createClient } from './core/client.js';
export { createContentApi } from './core/typed.js';
export { setDefaultClientFactory } from './core/default-client.js';
export { ApiError, isApiError, errorMessage } from './core/errors.js';
export type {
  ApiIssue, Client, ClientOptions, ErrorMessages, HttpMethod, MessageLocale, RequestOptions, ResolvedClientOptions,
} from './core/types.js';
export type { ContentApi, TypedContent, TypedListOptions } from './core/typed.js';
export type { AssetRef, AssetsClient, ContentClient, FilterValue, ListOptions, ListResult, ReadOptions } from './core/types.js';
export { utils } from './core/utils.js';
export type { Money, IdentifierKind } from './core/utils.js';
export type { AuthClient, Customer, SignInMethods } from './core/auth.js';
export type { AccountClient } from './core/account.js';
export { loopbackUrl } from './next/loopback.js';
export { serverClient, publicClient, getCustomer, requireCustomer } from './next/stubs.js';
export type { ServerClientOptions } from './next/server.js';
