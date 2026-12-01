# @opencloudcms/client

Storefront SDK for OpenCloudCMS. One import path, `@opencloudcms/client`, with conditional builds:

| Condition      | File                   | Used by                                   |
| -------------- | ---------------------- | ----------------------------------------- |
| `react-server` | `dist/esm/server.js`   | Next server components (no hooks/context) |
| `import`       | `dist/esm/index.js`    | browser / client components, ESM          |
| `require`      | `dist/cjs/index.js`    | CommonJS (Nest)                           |

Built with `tsc` twice (ESM and CJS); per-file `'use client'` directives are kept (no single-file bundle).

```ts
import { createClient, errorMessage, isApiError } from '@opencloudcms/client';

const client = createClient({ locale: 'vi-VN' }); // cookie mode, same origin
try {
  await client.request('POST', '/api/customer/auth/logout');
} catch (e) {
  if (isApiError(e)) alert(errorMessage(e, 'vi-VN'));
}
```

- `auth: 'cookie'` (default) never exposes tokens; `auth: 'bearer'` adds `Authorization: Bearer <getAccessToken()>` when the token is non-null.
- Non-2xx responses throw `ApiError { status, code, message, issues? }` from `{ error: { code, message, issues } }`
  (`http_<status>` otherwise, `network_error` when the request cannot be sent).
- `errorMessage(err | code, locale?, messages?)` returns en-US / vi-VN texts for the standard codes.
