# Releasing

The 9 packages (`@opencloudcms/schema`, `db`, `codegen`, `client`, `oauth2`, `assets`, `core`, `mcp`, `cli`) are released
together with one version. `opencloudcms init` writes `^<cli version>` for the packages of a new project, so the
versions must never drift apart.

A release is a `v<version>` tag pushed on a commit of `main`. The `release` workflow then:

1. **verify**: refuses a tag that is not on `main`, or whose version differs from a package or has no `CHANGELOG.md`
   section; runs build, tests, `smoke-init`, the `my-store` checks and
   `smoke-registry` (packs the packages, publishes them to a throwaway registry and runs
   `npx @opencloudcms/cli init` → migrate → build → start → setup → login against it, once installing with npm and
   once with pnpm); keeps the tested tarballs.
2. **publish** (GitHub environment `npm-publish`): checks the tag equals every package version, publishes **those
   tarballs** in dependency order (`cli` last), skips versions already on npm, then creates the GitHub Release from
   the version's `CHANGELOG.md` section. A version with a prerelease part (`0.2.0-beta.1`) goes to the `next`
   dist-tag; others to `latest`.

## Normal release

```bash
git checkout main && git pull
pnpm release:version 0.2.0            # sets the 9 versions, dates the "## Unreleased" section of CHANGELOG.md
# review CHANGELOG.md
git commit -am "release: v0.2.0" && git tag -a v0.2.0 -m v0.2.0 && git push --follow-tags
```

The tag must be annotated (`-a`): `git push --follow-tags` does not push lightweight tags. Watch the `release`
workflow in GitHub Actions. `release:version` refuses a version that is not greater than the
current one.

**A release failed half-way** (e.g. npm was down after 3 packages): fix the cause and re-run the failed jobs of the
same workflow run. Versions already on npm are skipped (also when npm's cache still hides them and the publish answers
"cannot publish over the previously published versions"), and an existing GitHub Release is left as is. Never re-tag a published version: npm does not allow
publishing the same version twice; bump to the next patch instead.

## One-time setup (before the first release)

npm can only attach a trusted publisher to a package that already exists, so `0.1.0` is published with a token and
everything after it with OIDC (no stored secret).

1. **npm**: create the organization `opencloudcms` on npmjs.com (it owns the `@opencloudcms` scope).
2. **GitHub**:
   - Settings → Environments: create `npm-publish`. Under *Deployment branches and tags* choose *Selected branches
     and tags* and add the tag rule `v*`, so only tag runs can use it. Optional: add yourself as required reviewer to
     approve every publish by hand.
   - Settings → Rules → Rulesets: add a **tag** ruleset targeting `v*` that restricts creation, update and deletion
     to the maintainers (bypass list). The workflow also refuses tags whose commit is not on `main`, but that check
     lives in the tagged commit's own workflow file, so the ruleset is what really limits who can release.
3. **First release (`0.1.0`)**:
   - On npmjs.com create a *granular access token*: packages and scopes `@opencloudcms` read and write, short
     expiry (e.g. 7 days), and tick **Bypass two-factor authentication** (a CI job cannot type an OTP; without it
     the publish fails with `EOTP` before any package goes out). Add it as the secret `NPM_TOKEN` of the
     `npm-publish` environment.
   - In `CHANGELOG.md` add the date to the `## 0.1.0` heading (`## 0.1.0 — YYYY-MM-DD`), commit on `main`.
   - `git tag -a v0.1.0 -m v0.1.0 && git push origin v0.1.0`, and wait for the workflow to finish.
4. **Switch to trusted publishing**: on npmjs.com, for each of the 9 packages → Settings → Trusted publishing →
   GitHub Actions: owner `anhdev97`, repository `Open-CMS`, workflow `release.yml`, environment `npm-publish`.
   Then delete the `NPM_TOKEN` secret and revoke the token on npmjs.com. Optionally set each package's
   publishing access to "Require two-factor authentication and disallow tokens".

From `0.1.1` on the workflow authenticates with OIDC only.

## Provenance

When the repository is public, packages are published with `--provenance`: npm shows that each version was built
from this repository by the `release` workflow. npm does not attest builds of private repositories, so a private
repository publishes without it.
