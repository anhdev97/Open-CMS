# OpenCloudCMS: Publish package lên npm — Design Spec

**Ngày:** 2026-12-06 · **Trạng thái:** Draft chờ review
**Package:** cả 8 package `@opencloudcms/*`, `.github/workflows`, `scripts/`

## 1. Mục đích

Người dùng ở bất kỳ đâu chạy `npx @opencloudcms/cli init my-cms`, nhận một project cài từ npm và chạy được ngay,
không cần clone repo. README đã hướng dẫn đúng lệnh này nhưng chưa package nào có trên npm.

### Mục tiêu

- 8 package (`schema`, `db`, `oauth2`, `assets`, `codegen`, `client`, `core`, `cli`) có trên npm, public, cùng một version.
- Release từ GitHub Actions khi push tag `v*`, dùng npm trusted publishing (OIDC, không lưu token) và provenance.
- Luồng của người dùng (`npx … init` → install → migrate → build → start) được thử với chính các tarball sắp publish,
  trước khi publish.

### Ngoài phạm vi

- Version riêng cho từng package (changesets).
- Tự sinh changelog từ commit.
- Publish `examples/*` hay docs site.
- Lệnh `opencloudcms upgrade` cho project đã init.

### Anti-goal

- Publish được nhưng `npx @opencloudcms/cli init` tạo ra project không chạy (thiếu file trong `dist`, `workspace:*`
  lọt vào package, native module không build, version lệch nhau).
- Một tag lỡ tay publish bản chưa qua test.

## 2. Hiện trạng

- Các package đã có `publishConfig.access: public`, `files`, `license: MIT`, cùng ở `0.1.0`. Chưa có `repository`.
- Phụ thuộc nội bộ dùng `workspace:*` (và `workspace:^` cho peer `@opencloudcms/client` của core).
- `packages/cli/src/index.ts:112` ghi tay `.version('0.1.0')`. `init` (`packages/cli/src/init/index.ts:139`) dùng số này
  làm range `^<version>` cho `@opencloudcms/core`, `schema`, `client`, `cli` trong project mới.
- `package.json` do `init` sinh (`templates.ts` `packageJson`) không có `pnpm.onlyBuiltDependencies`. pnpm 10 chặn
  install script mặc định nên `argon2` và `sharp` không được build trong project mới.
- `scripts/smoke-init.mjs` chỉ chạy `init --link` vào repo. Nhánh cài từ npm chưa từng chạy.
- CI (`.github/workflows/ci.yml`): build, test, smoke-init, migrate check của `examples/my-store`. Không có release.
- Trên npm: chưa có package nào, scope `@opencloudcms` chưa có organization.

## 3. Các hướng đã cân nhắc

| Hướng | Đánh đổi |
|---|---|
| A. Publish thủ công từ máy (`pnpm release`) | Đơn giản nhất. Phụ thuộc máy và token/OTP của chủ repo, không có provenance |
| **B. GitHub Actions publish khi push tag `v*`** (đã chọn) | Cấu hình npm một lần. Không lưu token, có provenance, mọi release đi qua cùng một bộ test |
| C. Changesets | Hợp với package có version độc lập. `init` buộc 8 package đi cùng version nên chỉ thêm phức tạp |

Chủ repo chọn B.

## 4. Thiết kế

### 4.1 Version lockstep

- Cả 8 package luôn cùng version. Version gốc là `packages/cli/package.json`.
- CLI đọc version từ `package.json` của chính nó lúc chạy (`require('../package.json').version` hoặc tương đương),
  bỏ chuỗi ghi tay. `program.version()` và `cliVersion` của `init` dùng số này.
- `scripts/release-version.mjs <version>`:
  - kiểm tra `<version>` là semver hợp lệ và lớn hơn version hiện tại;
  - ghi `version` vào `package.json` của 8 package;
  - đổi tiêu đề `## Unreleased` trong `CHANGELOG.md` thành `## <version> — <YYYY-MM-DD>` và thêm một mục
    `## Unreleased` trống phía trên;
  - in ra lệnh tiếp theo (`git commit -am "release: v<version>" && git tag -a v<version> -m v<version> && git push --follow-tags`;
    tag phải là annotated vì `--follow-tags` không đẩy lightweight tag).
  Script không commit, không tag, không push.
- Thêm vào root `package.json`: `"release:version": "node scripts/release-version.mjs"`.

### 4.2 Metadata package

Mỗi package trong 8 package thêm:

- `repository: { type: "git", url: "git+https://github.com/anhdev97/Open-CMS.git", directory: "packages/<tên>" }`
  (npm provenance yêu cầu `repository.url` khớp repo build);
- `homepage`, `bugs` trỏ về repo;
- `engines.node: ">=22"` (Node 20 hết hỗ trợ từ 04/2026; CI chạy Node 22 và 26 LTS) — *quyết định của Claude*;
- README tối thiểu cho package chưa có (schema, db, assets, codegen, cli): một đoạn mô tả và link về README gốc.

`files` giữ nguyên trừ khi bước kiểm tra tarball (4.4) chỉ ra thiếu file.

### 4.3 Template của `init`

- `package.json` sinh ra thêm:
  ```json
  "pnpm": { "onlyBuiltDependencies": ["argon2", "sharp", "esbuild", "@nestjs/core"] }
  ```
  Trường này chỉ pnpm đọc; npm và yarn bỏ qua. npm/yarn vẫn chạy install script mặc định.
- Nhánh `--link` giữ nguyên.

### 4.4 Thử luồng người dùng với local registry

Script mới `scripts/smoke-registry.mjs`, chạy trong CI (cả workflow `ci` và `release`):

1. `pnpm build`.
2. Khởi động Verdaccio tạm (cấu hình trong script hoặc `scripts/verdaccio.yaml`): scope `@opencloudcms/*` chỉ lấy
   từ local, mọi package khác proxy về registry.npmjs.org. Storage trong thư mục tạm.
3. `pnpm pack` 8 package (pnpm đổi `workspace:*` / `workspace:^` thành version thật), publish các tarball vào Verdaccio.
4. Kiểm tra mỗi tarball: không còn chuỗi `workspace:` trong `package.json`; mọi đường dẫn trong `main`, `types`,
   `exports`, `bin` có thật trong tarball.
5. Trong thư mục tạm ngoài repo, với `npm_config_registry` trỏ Verdaccio:
   `npx @opencloudcms/cli@<version> init app --pm pnpm --db-url <db tạm>`.
6. Trong `app`: `opencloudcms migrate:up`, `build`, `start`; kiểm tra `/admin` trả 200, setup Super Admin đầu tiên
   qua HTTP, đăng nhập thành công (chứng minh `argon2` chạy), trang `/` trả 200.
7. Dọn database tạm, dừng server và Verdaccio. Exit 0 = pass.

Mức kiểm tra ở bước 6 là tối thiểu bắt buộc. Builder có thể tái dùng hàm trong `smoke-init.mjs` (tách ra module
chung) nếu gọn hơn, nhưng `smoke-init.mjs` với `--link` vẫn chạy như cũ.

Chạy thử với `--pm npm` là *tùy builder*: thêm nếu thời gian CI chấp nhận được (pnpm là mặc định của `init`).

### 4.5 Workflow release

`.github/workflows/release.yml`, trigger `push: tags: ['v*']`.

- Job `verify`: giống job `test` của `ci.yml` (Postgres, build, test, smoke-init, migrate check) cộng
  `smoke-registry.mjs`. Builder có thể tách phần chung thành reusable workflow (`workflow_call`) để không lặp.
  Đầu job `verify`: kiểm tra commit được tag là tổ tiên của `origin/main` (`git merge-base --is-ancestor`); không
  phải thì fail. Tag trên nhánh khác hay commit lạc không bao giờ được publish — *quyết định của Claude*.
  `smoke-registry.mjs` để 8 tarball đã test trong một thư mục (`--out <dir>`); `verify` upload thư mục đó làm
  artifact `npm-tarballs`.
- Job `publish` (`needs: verify`, `environment: npm-publish`, `permissions: { contents: write, id-token: write }`):
  1. Kiểm tra tag `v<x>` bằng đúng version của cả 8 package; lệch thì fail.
  2. Tải artifact `npm-tarballs`. **Publish đúng các tarball đã test, không build lại** — *quyết định của Claude*.
  3. `npm publish <tarball> --access public --tag <dist-tag>`, thêm `--provenance` chỉ khi
     `github.event.repository.private` là `false` (npm chỉ tạo provenance cho repo public), dùng npm CLI ≥ 11.5.1
     (cài trong job) để có trusted publishing qua OIDC. Publish qua tarball của `pnpm pack` để `workspace:` đã được
     đổi, không phụ thuộc pnpm có hỗ trợ OIDC hay không.
  4. Thứ tự publish theo phụ thuộc: schema → db, codegen, client → oauth2 → assets → core → cli. `cli` cuối cùng để
     `npx @opencloudcms/cli` không bao giờ trỏ tới package chưa có.
  5. Dist-tag: version có phần prerelease (`0.2.0-beta.1`) → `next`; còn lại → `latest`.
  6. Một version đã có trên npm (chạy lại job sau khi lỗi giữa chừng) thì bỏ qua package đó thay vì fail
     (`npm view <name>@<version>` trước khi publish).
  7. Tạo GitHub Release từ tag, nội dung là mục của version đó trong `CHANGELOG.md`.

### 4.6 Release đầu tiên và việc cấu hình một lần

npm chỉ cho cấu hình trusted publisher trên package đã tồn tại. Vì vậy release đầu tiên (`0.1.0`) khác:

1. Chủ repo tạo organization `opencloudcms` trên npmjs.com.
2. Release `0.1.0`: workflow hỗ trợ fallback dùng secret `NPM_TOKEN` (granular token, chỉ publish scope
   `@opencloudcms`, hết hạn ngắn) khi secret tồn tại; không có secret thì dùng OIDC. Chủ repo thêm secret, push tag
   `v0.1.0`.
3. Sau khi 8 package có trên npm: trên từng package, cấu hình trusted publisher (repo `anhdev97/Open-CMS`, workflow
   `release.yml`, environment `npm-publish`), rồi xóa secret `NPM_TOKEN` và thu hồi token.
4. Từ `0.1.1` trở đi chỉ dùng OIDC.

Các bước này ghi vào `RELEASING.md` ở gốc repo, kèm quy trình release thường:
`pnpm release:version 0.2.0` → sửa CHANGELOG nếu cần → commit, tag, push → theo dõi workflow.

Version đầu tiên là `0.1.0` vì chưa từng có bản nào trên npm; mục "Unreleased" hiện tại trở thành `0.1.0` —
*quyết định của Claude, chủ repo đã đồng ý*. Các package đã ở `0.1.0` nên không chạy `release:version` cho bản này:
PR triển khai đổi tay tiêu đề `## Unreleased` thành `## 0.1.0` (ngày điền lúc tag) và thêm `## Unreleased` trống
phía trên. `release:version` vẫn chỉ nhận version lớn hơn version hiện tại.

### 4.7 README

Phần "Getting started" giữ lệnh `npx @opencloudcms/cli init`. Thêm một dòng về Node ≥ 22 (khuyên dùng 26 LTS) và pnpm ≥ 10 (hoặc npm).
Link tới `RELEASING.md` trong phần dành cho người phát triển monorepo.

## 5. Ràng buộc

- Chỉ chủ repo làm được: tạo npm organization, tạo/thu hồi token, cấu hình trusted publisher, tạo GitHub environment
  `npm-publish`.
- Không đổi hành vi `init --link` hay `smoke-init.mjs`.
- CI hiện có phải vẫn xanh.

## 6. Để lại cho builder

- Cách CLI đọc `package.json` (đường dẫn tương đối từ `dist`, JSON import…).
- Có tách reusable workflow hay không; có tách helper chung giữa hai smoke script hay không.
- Cấu hình Verdaccio cụ thể, cách chờ registry sẵn sàng.
- Có thêm chạy thử `--pm npm` hay không (4.4).
