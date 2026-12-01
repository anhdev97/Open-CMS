// `react-server` build: no React context or hooks evaluated here. Real Next server helpers; hooks are stubs that
// throw when called (the 'use client' Provider re-export comes later).
import { configureServerDefault } from './next/server.js';

// Server build: content entries without a bound client use `publicClient()` (loopback, no cookies, cacheable).
configureServerDefault();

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
export { serverClient, publicClient, getCustomer, requireCustomer } from './next/server.js';
export type { ServerClientOptions } from './next/server.js';
export { useCustomer, useClient, useSignIn, useSignOut, useAction } from './react/stubs.js';
