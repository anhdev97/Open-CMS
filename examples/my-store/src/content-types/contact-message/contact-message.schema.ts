// Source of truth for this content type. Edit by hand or from the admin
// Content Type Builder (which rewrites this file), then run `opencloudcms migrate:create`.
import { defineContentType, f } from '@opencloudcms/schema';

export default defineContentType({
  id: 'ct_contactmsg01',
  apiId: 'contactMessage',
  displayName: { 'en-US': 'Contact message', 'vi-VN': 'Tin nhắn liên hệ' },
  group: 'shop',
  // Private: written only by the `contact-submit` page action (src/actions/contact-submit.action.ts), read in the admin.
  private: true,
  fields: {
    name: f.text({ id: 'fld_contact_name', required: true, readOnly: true }),
    email: f.text({ id: 'fld_contact_email', required: true, readOnly: true }),
    phone: f.text({ id: 'fld_contact_phone', readOnly: true }),
    // order | size | return | other (the topics of the ContactModal form).
    topic: f.text({ id: 'fld_contact_topic', readOnly: true }),
    message: f.longText({ id: 'fld_contact_message', required: true, readOnly: true }),
    newsletter: f.boolean({ id: 'fld_contact_news', readOnly: true }),
    // The signed-in customer who sent it, if any (from the session, never from the form).
    customerId: f.text({ id: 'fld_contact_customer', readOnly: true, indexed: true }),
  },
});
