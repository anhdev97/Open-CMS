// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountMenu } from '../src/blocks/header-account/account-menu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('AccountMenu', () => {
  it('without an OpenCloudCmsProvider renders the static signed-out preview instead of throwing', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    act(() => root.render(createElement(AccountMenu, { signInLabel: 'Đăng nhập', signOutLabel: 'Đăng xuất' })));
    expect(el.textContent).toBe('Đăng nhập');
    expect(el.querySelector('button')).toBeNull();
    act(() => root.unmount());
  });
});
