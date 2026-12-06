# OpenCloudCMS: Version đã publish, preview và API token read-only — Design Spec

**Ngày:** 2026-10-25 · **Trạng thái:** Draft chờ review  
**Package:** `@opencloudcms/schema`, `@opencloudcms/db`, `@opencloudcms/core`, `@opencloudcms/cli`, example `examples/my-store`

## 1. Mục tiêu và phạm vi

### Mục tiêu

- Mỗi lần publish một entry ghi một bản version đầy đủ. Admin xem được ai đã publish và nội dung lúc đó, rồi khôi phục bản đó vào draft. Bản đang live không đổi cho đến khi có người publish lại.
- Website của project tự render preview. Core phát preview token sống ngắn và trả JSON draft hoặc một version.
- Content type có thể yêu cầu API token read-only để đọc bản published. Type đang có vẫn public.

### Trong phạm vi

- Cột mới trên `opencms_entry_versions`, API liệt kê / xem / khôi phục.
- Hai bảng token opaque (hash SHA-256): API token và preview token.
- Cờ schema `access: 'public' | 'token'`.
- Cổng `GET /api/content` theo cờ đó.
- `GET /api/preview/content` cho website.
- Trang preview cố định `/preview` trong app của project. `opencloudcms init` luôn sinh trang này. `examples/my-store` có cùng trang.
- Admin: lịch sử trên trang entry, Settings API tokens, và UI content type gồm danh sách, dialog tạo tên, trang chi tiết quản lý field.
- Quyền `settings.api-tokens`. Bốn bộ dịch admin.

### Ngoài phạm vi

- Lịch sử từng lần lưu draft, tạo, xóa, unpublish.
- Nhật ký thay đổi schema.
- API token full-access hoặc ghi nội dung.
- Core tự render trang website.
- Job xóa token hết hạn.
- URL preview khai báo trên từng content type.

## 2. Quyết định chính

| # | Quyết định | Lý do |
|---|---|---|
| V1 | Snapshot chỉ lúc publish và approve, trong cùng transaction với dòng published | Draft bị ghi đè không cần lịch sử |
| V2 | Khôi phục ghi đè draft, mọi locale và quan hệ. Dòng published không đổi | Publish lại vẫn đi qua validation và review |
| V3 | Khôi phục không chạy `beforeUpdate` hay `beforePublish` | Bản khôi phục phải đúng snapshot |
| V4 | Hai bảng token, secret opaque, chỉ lưu SHA-256 | API token sống lâu và preview token sống ngắn không dùng lẫn |
| V5 | `GET /api/content` của type `public` vẫn mở khi không có header `Authorization` | Storefront hiện tại không gãy |
| V6 | `access` nằm trên schema, cạnh `review`. Vắng mặt nghĩa là `public`. Chỉ ghi file khi là `'token'` | Cùng kiểu với `review`: hành vi của type là code |
| V7 | Đổi `access` là metadata-only: cập nhật snapshot schema, không sinh SQL | Diff đã coi metadata khác DDL |
| V8 | Preview mở `{preview.baseUrl}/preview?...` | Nest giữ mọi đường `/api`, route Next dưới `/api` không chạy |
| V11 | Trang `/preview` là một trang cố định, luôn có trong app người dùng khi `opencloudcms init` | Mọi project gen ra đều xem được draft và version. Không có URL preview riêng từng content type |
| V9 | Preview token sống 30 phút, dùng lại được đến khi hết hạn, gắn một document và có thể gắn một version | Trang preview gọi JSON nhiều lần trong phiên |
| V10 | UI content type tách danh sách, dialog tạo tên, và trang chi tiết field | Form field không nằm trên danh sách |

## 3. Dữ liệu

Migration core `0006_entry_versions_and_tokens`.

### 3.1 `opencms_entry_versions`

Giữ `id`, `content_type`, `document_id`, `snapshot` (jsonb, hình `PublishedDocument`: `documentId`, `shared`, `translations`), `created_at`.

Thêm:

- `published_by uuid` null, không khóa ngoại sang `auth_users`. Dòng cũ để null.
- `seq integer not null`. Unique `(content_type, document_id, seq)`.

Backfill `seq` bằng `row_number()` theo `created_at`, rồi `id`, trong từng `(content_type, document_id)` trước khi đặt `not null` và unique.

Xóa entry xóa mọi dòng version của `(content_type, document_id)` trong cùng transaction. Unpublish không thêm và không xóa version.

### 3.2 `opencms_api_tokens`

| Cột | | 
|---|---|
| `id` | uuid, PK |
| `name` | varchar(100), not null |
| `token_hash` | char(64), unique, SHA-256 hex của secret |
| `token_prefix` | varchar(12), 12 ký tự đầu của secret |
| `api_ids` | `text[]` not null |
| `expires_at` | timestamptz null = không hạn |
| `last_used_at` | timestamptz null |
| `created_by` | uuid null, không khóa ngoại |
| `created_at` | timestamptz not null default `now()` |
| `revoked_at` | timestamptz null |

Secret là `ocms_` + 32 byte ngẫu nhiên, base64url. Không lưu secret. Argon2 không dùng ở đây vì không tra được theo hash.

### 3.3 `opencms_preview_tokens`

| Cột | |
|---|---|
| `id` | uuid, PK |
| `token_hash` | char(64), unique |
| `api_id` | varchar(64) not null |
| `document_id` | uuid not null |
| `version_id` | uuid null. Null = draft hiện tại |
| `locale` | text not null |
| `expires_at` | timestamptz not null |
| `created_by` | uuid null, không khóa ngoại |
| `created_at` | timestamptz not null default `now()` |

Không có `revoked_at`. Hết hạn thì lúc tra cứu từ chối. Xóa entry xóa các dòng preview token của document đó trong cùng transaction. Bản này không có API thu hồi preview token và không có job dọn dòng hết hạn.

### 3.4 Schema và config

`ContentTypeDefinition.access?: 'public' | 'token'`. `defineContentType` và `normalizeDefinition` chỉ giữ khi giá trị là `'token'`. `validate` từ chối giá trị khác. Printer ghi `access: 'token'` cạnh `review`, và chỉ khi bật.

`OpenCloudCmsConfig.preview?: { baseUrl: string }`. Khi có, `resolveConfig` bắt `baseUrl` là origin `http:` hoặc `https:`, pathname rỗng hoặc `/`, không có search hay hash. Sai thì process không lên. Khi vắng, nút Preview tắt theo mục 6.3 và POST preview trả 409.

Quyền mới `settings.api-tokens` trong `PERMISSIONS`. Super Admin nhận vì nhóm `system` có mọi quyền. Seed Contenter và Reviewer không thêm quyền này. Không cần migration nhóm.

## 4. Publish, xem, khôi phục

Publish và approve đã dùng một pipeline. Trong transaction đó, sau khi copy draft sang dòng published, insert version:

- `snapshot` = `PublishedDocument` đã export (field dùng chung, mọi locale, quan hệ).
- `published_by` = id user.
- `seq` = `max(seq) + 1` của document, hoặc `1`. Transaction khóa các dòng version của document đó (`SELECT … FOR UPDATE`) trước khi tính `max`, để hai lần publish đồng thời không lấy cùng một số. Unique `(content_type, document_id, seq)` là chốt cuối: nếu insert vẫn đụng unique, cả transaction publish rollback và API trả 409 `conflict`.

`GET /api/admin/content/:apiId/:documentId/versions` cần `content.read`. Trả `{ data: [{ id, seq, createdAt, publishedBy }] }` theo `seq` giảm dần. Không có snapshot. `publishedBy` là `{ id, name }` khi user còn trong `auth_users`, `{ id, name: null }` khi user đã xóa, `null` khi `published_by` null. Join giống workflow đang join `auth_users`.

`GET …/versions/:versionId` cần `content.read`. Thêm `snapshot`. Version không thuộc type và document này thì 404.

`POST …/versions/:versionId/restore` cần cùng quyền với sửa draft: `content.update`, và khi workflow đang `in_review` thì `content.publish`, nếu không thì 409 `in_review_locked` (cùng `guardUpdate`). Trong một transaction:

- Ghi `shared` lên dòng draft.
- Xóa locale draft không còn trong snapshot. Upsert từng locale của snapshot.
- Thay quan hệ của dòng draft.
- `updated_at = now()`. `published_at` của draft giữ nguyên, nên `hasUnpublishedChanges` thành true theo luật timestamp hiện có.
- Không đụng dòng published. Không tạo version mới. Không chạy hook.

Response là draft sau khi ghi, cùng dạng PATCH, cộng `skipped`.

`skipped` là mảng `{ field, locale, targetId?, reason }`. `locale` là `null` khi key nằm ở `shared`.

- `unknown_field`: key trong snapshot không còn trên schema. Bỏ qua.
- `missing_target`: id asset hoặc taxonomy term không còn. Bỏ khỏi cột hoặc bảng quan hệ trước khi ghi, để không vướng khóa ngoại.

Id `reference` ghi lại như trong snapshot, vì reference không có khóa ngoại. Field mới trên schema, không có trong snapshot, để trống trên draft và không đưa vào `skipped`.

Lần publish sau chạy validation publish và review như một lần publish thường.

Đổi response danh sách version (bỏ snapshot nhúng) là breaking change của `GET …/versions` trên v0.1. Chi tiết chuyển sang `GET …/versions/:versionId`.

## 5. API token và `GET /api/content`

Đường `/api/admin/api-tokens`, quyền `settings.api-tokens`.

- `GET` trả `id`, `name`, `prefix`, `apiIds`, `expiresAt`, `lastUsedAt`, `createdAt`, `revokedAt`. Có cả token đã thu hồi. Không có secret.
- `POST` nhận `name` (1–100, trim), `apiIds` (ít nhất một `apiId` của content type đang tồn tại, kể cả type `public`), `expiresAt` (ISO-8601 trong tương lai, hoặc null = không hạn). 201 kèm `token` đúng một lần.
- `PATCH` sửa `name`, `apiIds`, `expiresAt` với cùng luật. Secret không đổi.
- `POST …/:id/revoke` ghi `revoked_at`. Gọi lại trên token đã thu hồi thì 204, `revoked_at` giữ lần đầu.

`GET /api/content/:apiId` và `GET …/:documentId`:

- Type `public`, không có header `Authorization`: trả published như hiện tại.
- Type `public`, Bearer là API token còn hạn, chưa thu hồi: trả published. Token không bắt buộc.
- Type `token`, Bearer thỏa và `apiIds` chứa `apiId`: trả published, rồi cập nhật `last_used_at`.
- Header `Authorization` có mặt nhưng không phải `Bearer`, token không tồn tại, hết hạn, đã thu hồi, hoặc sai định dạng: 401 `invalid_api_token`, kể cả type `public`.
- Type `token` mà thiếu header hoặc token không chứa `apiId`: cùng 401 `invalid_api_token`.

Một mã cho mọi thất bại, để không lộ token có tồn tại hay không. Preview token dùng trên `/api/content` cũng là 401 `invalid_api_token`.

API token chỉ đọc published. CORS `/api/content` giữ nguyên: GET, không credentials. Token gọi từ server của website.

## 6. Preview

### 6.1 Tạo token

`POST /api/admin/content/:apiId/:documentId/preview`, quyền `content.read`, body `{ locale, versionId? }`.

- `locale` phải là locale đang bật.
- `versionId` vắng: draft phải tồn tại. Token `version_id` null.
- `versionId` có: version phải thuộc document. Token trỏ version đó.
- `preview` chưa cấu hình: 409 `preview_not_configured`.
- Hạn 30 phút kể từ lúc tạo.

Response `{ url, expiresAt }`. `url` là `{baseUrl}/preview?apiId=&documentId=&locale=&token=`, thêm `&versionId=` khi có. Secret chỉ nằm trong `url`.

### 6.2 JSON cho website

`GET /api/preview/content` gắn `@Public()` trên handler (guard đã đọc decorator này, không cần nới `publicPathPrefixes`). Query bắt buộc `apiId`, `documentId`, `locale`. `versionId` bắt buộc khi token có version, và vắng khi token là draft. Header `Authorization: Bearer <preview token>`.

Khớp hash, chưa hết hạn, và mọi query khớp dòng token thì trả:

```json
{
  "data": {},
  "preview": { "expiresAt": "", "versionId": null, "seq": null }
}
```

`data` cùng hình một entry của `GET /api/content/:apiId/:documentId`. Draft: `status: "draft"`, locale theo chuỗi fallback hiện có (locale của token, rồi locale mặc định). Version: `status: "version"`, `preview.versionId` và `preview.seq` được điền, nội dung là `shared` cộng translation của locale đó với cùng fallback. API token gọi endpoint này thì 401 `invalid_preview_token`. Mọi lệch query, token hết hạn, hoặc token không có cũng là mã đó.

### 6.3 Trang preview cố định trong app người dùng

Đường dẫn là `/preview`. Không có trang preview thứ hai, không có `previewPath` theo content type.

`opencloudcms init` luôn ghi hai file này vào app của project, cùng lúc với `app/(site)/page.tsx`. `examples/my-store` dùng đúng hai file đó. Core không ship HTML của trang này.

- `app/(site)/preview/page.tsx` là trang cố định: banner preview và danh sách field. Mọi content type dùng trang này.
- `app/(site)/preview/actions.ts` nhận `token`, gọi API preview, ghi cookie, rồi redirect về `/preview` không còn `token`. App Router không cho `route.ts` và `page.tsx` cùng một segment, nên bước đặt cookie nằm ở server action.

Lần mở có `token`:

1. Server action gọi `{OPENCLOUDCMS_PUBLIC_URL}/api/preview/content` với Bearer lấy từ query.
2. 401 thì trả 401, không set cookie.
3. Thành công thì set cookie `opencloudcms_preview` = secret, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age` đến `expiresAt`, `Secure` khi request là https. Redirect 302 về chính `/preview?apiId=&documentId=&locale=` (thêm `versionId` khi có). Query không còn `token`.

Lần mở sau, không có `token`, cookie còn hạn: trang gọi lại endpoint và render. Nội dung cố định của trang là banner preview (`status`, `seq` khi có) và danh sách field của entry. Mọi content type dùng cùng một trang này.

## 7. Giao diện admin

Nhãn mới nằm trong `en-US`, `vi-VN`, `fr-FR`, `id-ID`.

### 7.1 Trang entry

Khi đang sửa một document và user có `content.read`, danh sách lịch sử hiện `seq`, thời điểm, tên người publish. Danh sách chỉ gọi `GET …/versions`. Bấm một dòng thì gọi `GET …/versions/:id` và hiện field của locale đang chọn bằng `FieldInput` disabled.

**Preview** trên form gửi `POST …/preview` không `versionId` rồi `window.open(url)`. Mỗi dòng lịch sử có preview riêng, gửi `versionId`. 409 `preview_not_configured` thì toast, không mở tab.

**Khôi phục** hiện khi user được lưu draft (`content.update`, và `content.publish` nếu In review). Hộp xác nhận nói bản đang live không đổi. Thành công thì form nạp draft trả về. `skipped` không rỗng thì hiện danh sách field bị bỏ.

### 7.2 Content type

Thay màn Builder hiện tại (dropdown chọn type và form field trên cùng một trang) bằng ba màn. Tab Groups giữ trên trang danh sách, query `?tab=groups`.

**Danh sách** `/settings/content-types`, cùng khung trang Người dùng:

- `PageHeader`. Nút **Tạo** chỉ trên tab Content types, khi `schemaEditable`. Tab Groups không hiện nút này.
- Skeleton khi tải, `EmptyState` khi chưa có type, `ErrorAlert` khi lỗi.
- Bảng trong `Card`: tên, API id, nhóm, số field, review, chế độ đọc (`public` hoặc `token`).
- Bấm tên thì sang chi tiết. Menu `⋯` có **Chi tiết** và **Xóa**. Xóa vẫn là confirm archive.
- Không có form field, không có dropdown chọn type, không có plan migration trên trang này.
- `schemaEditable: false`: cảnh báo chỉ đọc như hôm nay, nút Tạo tắt.

`/settings/content-types?type=` bỏ. Link ở Home và trang entry (`content.editSchema`, `home.editSchema`) trỏ `/settings/content-types/:apiId`. `/builder` vẫn redirect về danh sách.

**Dialog tạo** chỉ có ô **Tên**. Không có field, review, nhóm, ô API id, hay plan.

`apiId` tính ở client và hiện thành dòng gợi ý dưới ô:

1. `NFKD`, bỏ dấu combining, rồi đổi `đ`/`Đ` thành `d`/`D` (`đ` không tách bằng NFKD).
2. Tách bằng ký tự không phải chữ hoặc số. Bỏ đoạn rỗng. Bỏ chữ số đứng đầu mỗi đoạn.
3. Đoạn đầu viết thường. Đoạn sau viết hoa chữ đầu, phần còn lại viết thường.
4. Kết quả phải khớp `^[a-z][a-zA-Z0-9]{0,39}$`. Không ra được thì gợi ý trống và nút tạo tắt.
5. Trùng `apiId` đã có thì lỗi trên ô tên.

Ví dụ `Sản phẩm` thành `sanPham`. Gửi `POST /api/admin/content-types` với definition đủ `id`, `apiId`, `displayName` là chuỗi tên đã gõ, `fields: []`. API tạo type hiện tại vẫn nhận definition đầy đủ cho CLI và lần lưu ở trang chi tiết. Dialog không thêm endpoint mới. Tạo xong thì `navigate` tới trang chi tiết.

**Chi tiết** `/settings/content-types/:apiId` (`RouteId` mới, `matchRoute` nhận ba segment `settings/content-types/:apiId`):

- Header là tên type và nút về danh sách.
- Editor đang ở Builder chuyển hết sang đây: tên theo từng locale, `apiId` kèm cảnh báo đổi tên, nhóm, công tắc review, công tắc “đọc published cần API token”, từng field, thêm/xóa/đổi thứ tự field, plan và lưu.
- Bật công tắc access thì payload có `access: 'token'`. Tắt thì bỏ khóa. Plan của lần chỉ đổi access là metadata-only, `sql` rỗng.
- `apiId` không có trên registry thì `NotFound`.

### 7.3 Settings API tokens

Mục nav mới `/settings/api-tokens`, `permission: 'settings.api-tokens'`, `RouteId` `settingsApiTokens`.

Bảng: tên, tiền tố, các content type, hạn, lần dùng cuối, trạng thái thu hồi. Tạo: tên, chọn nhiều type, hạn là không hạn, 7 ngày, 30 ngày, 90 ngày, hoặc một ngày giờ cụ thể. Sau 201, dialog hiện secret một lần và nút copy. Sửa tên, danh sách type, hạn. Thu hồi qua confirm. Secret không sửa.

## 8. Lỗi

| Tình huống | Kết quả |
|---|---|
| Version không thuộc document | 404 |
| Hai publish cùng document đụng unique `seq` | 409 `conflict` |
| Khôi phục khi In review, thiếu `content.publish` | 409 `in_review_locked` |
| Chưa có `preview.baseUrl` | 409 `preview_not_configured` |
| API token sai, hết hạn, thu hồi, sai scheme, hoặc type `token` không đủ `apiIds` | 401 `invalid_api_token` |
| Preview token sai, hết hạn, hoặc query không khớp | 401 `invalid_preview_token` |
| `apiIds` rỗng, type không tồn tại, `expiresAt` không phải tương lai, tên token rỗng hoặc dài hơn 100 | 422 `validation_failed` |
| Tên content type không ra `apiId` hoặc trùng | 422 trên ô tên. Server vẫn trả lỗi schema hiện có nếu client gửi `apiId` trùng |

## 9. Kiểm thử

- Publish và approve mỗi lần thêm một version, đúng `published_by` và `seq`. Hai publish tuần tự cho `seq` 1 rồi 2. Danh sách không có `snapshot`. `GET` một version có `snapshot`. Unpublish không thêm dòng. Xóa entry xóa version và preview token của document.
- Khôi phục ghi mọi locale và quan hệ lên draft. Dòng published giữ nguyên. Asset đã xóa nằm trong `skipped` với `missing_target`. Key field đã bỏ nằm trong `skipped` với `unknown_field`. In review thiếu `content.publish` thì 409 và draft không đổi.
- Type `public` không header thì 200. Bearer hỏng thì 401. Type `token` với token đúng `apiIds`, còn hạn, thì 200 và `last_used_at` đổi. Preview token gọi `/api/content` thì 401. API token gọi `/api/preview/content` thì 401.
- `POST …/preview` trả URL bắt đầu bằng `baseUrl` và path `/preview`. `GET /api/preview/content` trả draft hoặc snapshot đúng locale. Query document khác token thì 401. Thiếu `preview` trong config thì POST trả 409.
- `POST /api/admin/api-tokens` trả `token` một lần. `GET` sau đó không có secret. Thu hồi rồi gọi `/api/content` của type `token` thì 401. `PATCH` giữ nguyên hash.
- Bật `access: 'token'` cho plan `metadata-only` và `sql` rỗng. File schema in ra `access: 'token'`. Bỏ cờ thì file không còn khóa đó.
- Pure `apiIdFromName('Sản phẩm') === 'sanPham'`. Chuỗi không ra camelCase thì `null`. Nút khôi phục trên entry theo cùng điều kiện với nút lưu draft.
- Bốn file message có khóa của lịch sử, preview, API token, danh sách content type, dialog tạo, và trang chi tiết.
- Template `init` luôn chứa `app/(site)/preview/page.tsx` và `app/(site)/preview/actions.ts`.

## 10. Ranh giới file

- `@opencloudcms/schema`: `access`, `PERMISSIONS`, validate, `defineContentType`, printer, `preview` trên config.
- `@opencloudcms/db`: migration `0006`, tên bảng trong `SYSTEM_TABLES`.
- `@opencloudcms/core`: ghi version, restore, hai service token, guard delivery, controller preview content, admin UI.
- `@opencloudcms/cli`: `init` luôn sinh `app/(site)/preview/page.tsx` và `app/(site)/preview/actions.ts` trong app người dùng.
- `examples/my-store`: cùng hai file preview. `opencloudcms.config.ts` đặt `preview.baseUrl` bằng `process.env.OPENCLOUDCMS_PUBLIC_URL ?? 'http://localhost:4000'`.
