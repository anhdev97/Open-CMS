import type { ApiIssue, ErrorMessages, MessageLocale } from './types.js';

/** A failed API call: `{ error: { code, message, issues? } }`, `http_<status>` for other bodies, `network_error` (status 0). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly issues?: ApiIssue[];
  /** The raw `error` object of the response body (extra fields such as `signIn`). */
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message?: string, issues?: ApiIssue[], details?: Record<string, unknown>) {
    super(message || code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (issues) this.issues = issues;
    if (details) this.details = details;
  }
}

export const isApiError = (e: unknown): e is ApiError =>
  e instanceof ApiError || (typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'ApiError' && typeof (e as { code?: unknown }).code === 'string');

const GENERIC = '__generic';

const BUILT_IN: Record<string, Record<MessageLocale, string>> = {
  invalid_identifier: { 'en-US': 'Enter a valid email address or phone number.', 'vi-VN': 'Vui lòng nhập email hoặc số điện thoại hợp lệ.' },
  identifier_kind_disabled: { 'en-US': 'This type of sign-in is not accepted.', 'vi-VN': 'Hình thức đăng nhập này không được hỗ trợ.' },
  method_disabled: { 'en-US': 'This sign-in method is not available.', 'vi-VN': 'Phương thức đăng nhập này không khả dụng.' },
  invalid_code: { 'en-US': 'The code is incorrect or has expired.', 'vi-VN': 'Mã không đúng hoặc đã hết hạn.' },
  invalid_credentials: { 'en-US': 'Incorrect sign-in details.', 'vi-VN': 'Thông tin đăng nhập không đúng.' },
  account_disabled: { 'en-US': 'This account has been disabled.', 'vi-VN': 'Tài khoản này đã bị vô hiệu hóa.' },
  rate_limited: { 'en-US': 'Too many attempts. Please try again later.', 'vi-VN': 'Bạn đã thử quá nhiều lần. Vui lòng thử lại sau.' },
  weak_password: { 'en-US': 'This password is too weak.', 'vi-VN': 'Mật khẩu quá yếu.' },
  validation_failed: { 'en-US': 'Please check the information you entered.', 'vi-VN': 'Vui lòng kiểm tra lại thông tin đã nhập.' },
  unauthenticated: { 'en-US': 'Please sign in to continue.', 'vi-VN': 'Vui lòng đăng nhập để tiếp tục.' },
  login_expired: { 'en-US': 'Your sign-in has expired. Please start again.', 'vi-VN': 'Phiên đăng nhập đã hết hạn. Vui lòng thử lại.' },
  invalid_state: { 'en-US': 'Sign-in could not be completed. Please start again.', 'vi-VN': 'Không thể hoàn tất đăng nhập. Vui lòng thử lại từ đầu.' },
  unknown_action: { 'en-US': 'This action is not available.', 'vi-VN': 'Thao tác này không khả dụng.' },
  action_failed: { 'en-US': 'The action could not be completed. Please try again.', 'vi-VN': 'Không thể thực hiện thao tác. Vui lòng thử lại.' },
  network_error: { 'en-US': 'Cannot connect. Check your connection and try again.', 'vi-VN': 'Không thể kết nối. Vui lòng kiểm tra mạng và thử lại.' },
  [GENERIC]: { 'en-US': 'Something went wrong. Please try again.', 'vi-VN': 'Đã xảy ra lỗi. Vui lòng thử lại.' },
};

const toMessageLocale = (locale?: string): MessageLocale => (locale && /^vi(\b|[-_])/i.test(locale) ? 'vi-VN' : 'en-US');

/** User-facing text for an error or error code (en-US / vi-VN), `extra` taking precedence over the built-ins. */
export function errorMessage(err: unknown, locale?: string, extra?: ErrorMessages): string {
  const loc = toMessageLocale(locale);
  const code = typeof err === 'string' ? err : isApiError(err) ? err.code : GENERIC;
  const own = extra?.[code];
  const builtIn = BUILT_IN[code];
  return own?.[loc] ?? builtIn?.[loc] ?? own?.['en-US'] ?? BUILT_IN[GENERIC][loc];
}
