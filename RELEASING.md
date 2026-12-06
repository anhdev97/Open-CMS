# Releasing

The 8 packages (`@opencloudcms/schema`, `db`, `codegen`, `client`, `oauth2`, `assets`, `core`, `cli`) are released
together with one version. `opencloudcms init` writes `^<cli version>` for the packages of a new project, so the
versions must never drift apart.

A release is a `v<version>` tag pushed on a commit of `main`. The `release` workflow then:

1. **verify**: refuses a tag that is not on `main`; runs build, tests, `smoke-init`, the `my-store` checks and
   `smoke-registry` (packs the packages, publishes them to a throwaway registry and runs
   `npx @opencloudcms/cli init` → migrate → build → start → setup → login against it); keeps the tested tarballs.
2. **publish** (GitHub environment `npm-publish`): checks the tag equals every package version, publishes **those
   tarballs** in dependency order (`cli` last), skips versions already on npm, then creates the GitHub Release from
   the version's `CHANGELOG.md` section. A version with a prerelease part (`0.2.0-beta.1`) goes to the `next`
   dist-tag; others to `latest`.

## Normal release

```bash
git checkout main && git pull
pnpm release:version 0.2.0            # sets the 8 versions, dates the "## Unreleased" section of CHANGELOG.md
# review CHANGELOG.md
git commit -am "release: v0.2.0" && git tag v0.2.0 && git push --follow-tags
```

Watch the `release` workflow in GitHub Actions. `release:version` refuses a version that is not greater than the
current one.

**A release failed half-way** (e.g. npm was down after 3 packages): fix the cause and re-run the failed jobs of the
same workflow run. Versions already on npm are skipped. Never re-tag a published version: npm does not allow
publishing the same version twice; bump to the next patch instead.

## One-time setup (before the first release)

npm can only attach a trusted publisher to a package that already exists, so `0.1.0` is published with a token and
everything after it with OIDC (no stored secret).

1. **npm**: create the organization `opencloudcms` on npmjs.com (it owns the `@opencloudcms` scope).
2. **GitHub** → Settings → Environments: create `npm-publish`. Optional: add yourself as required reviewer to approve
   every publish by hand.
3. **First release (`0.1.0`)**:
   - On npmjs.com create a *granular access token*: packages and scopes `@opencloudcms` read and write, short
     expiry (e.g. 7 days). Add it as the secret `NPM_TOKEN` of the `npm-publish` environment.
   - In `CHANGELOG.md` add the date to the `## 0.1.0` heading (`## 0.1.0 — YYYY-MM-DD`), commit on `main`.
   - `git tag v0.1.0 && git push origin v0.1.0`, and wait for the workflow to finish.
4. **Switch to trusted publishing**: on npmjs.com, for each of the 8 packages → Settings → Trusted publishing →
   GitHub Actions: owner `anhdev97`, repository `Open-CMS`, workflow `release.yml`, environment `npm-publish`.
   Then delete the `NPM_TOKEN` secret and revoke the token on npmjs.com. Optionally set each package's
   publishing access to "Require two-factor authentication and disallow tokens".

From `0.1.1` on the workflow authenticates with OIDC only.

## Provenance

When the repository is public, packages are published with `--provenance`: npm shows that each version was built
from this repository by the `release` workflow. npm does not attest builds of private repositories, so a private
repository publishes without it.
