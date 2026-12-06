# Storefront SDK + page actions — follow-ups (deferred minors)

Deferred during per-task and final reviews; triaged "can ship" by the final whole-branch review.

- Task 1: fix round 1 sent (query merge important + 4 minors). Deferred minors: shallow freeze of options; isApiError duck-type lacks status check; index/server export lists duplicated; exports test builds in beforeAll; tsconfig excludes tests; build order client-before-core enforced only when core depends on client (T7).
- Task 2: minor (deferred): sequential chunk fetches; get() null for unknown apiId (doc); dead FilterValue re-export/unused generic; isAbsolute treats any scheme:. CARRY → T3: bearer token + credentials 'include' must only go to baseUrl's origin (not foreign absolute URLs); typed Proxy returns undefined for 'then'.
- Task 3: fix round 1 sent (origin resolution important + 3 minors). Deferred: signIn/followRedirect no-op without location (doc).
- Task 4: minor (deferred): no-store default clashes with next.revalidate in serverClient; stubs throw sync; Request headers dropped in wrapper; cached default client fixes PORT.
- Task 5: Ruling: server-side default client = createClient({ baseUrl: loopbackUrl() }) importing only next/loopback (no next/server edge in the browser graph) — dynamic import('next/headers') still enters bundler graphs — cost: none. Fix round 1 sent (2 important + minors). Deferred: initialCustomer only read at mount (document).
- Task 5: complete (commits 3a22c6a..b50f93a, review clean). Minor: exports test matches exact export-list string.
- Task 6: complete (commits b50f93a..b850c23, review clean). Minor: stray blank line in my-store package.json; substring asserts; empty-list render untested. Release note: @opencloudcms/client must publish at CLI version.
- Task 7: minor (deferred): fail() loses message on non-{error} bodies (pass e.message); query encoding not byte-identical (cache keys change once — accepted); FetchError('') message 'http_n'; isApiError misses FetchError from second copy; no getJson unit test; preview-route.ts still raw fetch.
- Task 8: minor (deferred): PreviewOnError catches all errors (rethrow unless missing-provider); /account effect deps may refire me(); no unmount guard on me() in effect; header slot is 'slot' not 'account'.
- Task 9: complete (commits c807b21..cb2e1d9, review clean). Deferred: body limit 1MB for actions; no default perIp.
- Task 10: complete (commits cb2e1d9..136b4fc, review clean w/ ruling). CARRY → T13: paramTypeIssue should check entryRef uuid, number min/max, text max, url rule. Minor: submit Button double-reported issues; isClickable shape-only.
- Task 11: fix round 1 sent (useAction in-flight guard important + 5 minors + sign-in overlay per spec). Deferred: default confirm is window.confirm (document theming via UiAdapter.confirm in T15 README).
- Task 11: complete (commits 136b4fc..f98ee4b, review clean). Minor: overlay test dialog cleanup unclear.
- Task 12: minor (deferred): fieldset-disabled controls collected (use :disabled); repeated boolean checkboxes → array of booleans; no-JS POST loses input before hydration (spec non-goal wording). CARRY → T14: preview state at runner level (ActionScope sets it on the runner) so useAction in custom code is also blocked in draft preview.
- Task 13: fix round 1 sent (3 important: @entry gating, stuck submit, eject Form; 3 minors). Deferred: dropped undeclared params on edit (warn); nested Form slot rule one level; blocks-check doesn't list unknown actions; editor scope only via CanvasFrame.
- Task 13: complete (commits 1886957..4ecf17e, review clean). Minor: unbound composed '@entry' fallback comment stale; publish issue paths lack location.
- Task 14: complete (commits 4ecf17e..751d991, review clean). Minor: perVisitor setHeader('Vary') overwrites CORS 'Origin' (append instead); preview flag set during render; 2 session lookups with pageHooks; ctx.page for customer page with anonymous caller (doc for action authors).
- Task 15: complete (commits 751d991..12a792a, review clean). Minor: any ConflictException treated as duplicate (check requestId path); replayed id with different params returns first order (doc); CHANGELOG blank line.
- Final fix wave: complete (commits 12a792a..e4c30e6, re-review clean). Minor: multi-sort comma split in unlistedQueryKeys unverified; place-order retry path not wrapped.
