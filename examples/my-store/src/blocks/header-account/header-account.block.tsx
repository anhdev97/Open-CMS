// A store block: the customer's account entry of the store header (StoreHeader's slot). On the website it renders
// the client component AccountMenu (sign in / the customer's name and sign out, via @opencloudcms/client); in the
// editor, where there is no shopper, a static preview of the signed-out button.
import { b, composedHelpers, defineBlock } from '@opencloudcms/core/blocks';
import { AccountMenu } from './account-menu';

export default defineBlock({
  name: 'HeaderAccount',
  label: { 'en-US': 'Header account', 'vi-VN': 'Tài khoản (đầu trang)' },
  category: 'commerce',
  icon: 'user-round',
  // Receives the reserved `_editor` prop (true on the editor canvas).
  usesLocale: true,
  fields: {
    signInLabel: b.text({ label: 'Sign-in button', default: 'Đăng nhập' }),
    signOutLabel: b.text({ label: 'Sign-out button', default: 'Đăng xuất' }),
  },
  render: (props) =>
    composedHelpers.editor(props) ? (
      <span className="inline-flex h-9 items-center rounded-md border px-3 text-sm font-medium">{props.signInLabel}</span>
    ) : (
      <AccountMenu signInLabel={props.signInLabel} signOutLabel={props.signOutLabel} />
    ),
});
