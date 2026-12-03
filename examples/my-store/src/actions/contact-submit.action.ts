// The contact form of the ContactModal overlay (a Form element running `contact-submit`). Server only: the default
// client behaviour shows field errors next to the fields, then resets the form and toasts on success.
// Stored as a private `contactMessage` entry (Content > Contact message in the admin); never served publicly.
import { defineAction } from '@opencloudcms/core';
import { z } from 'zod';

const input = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().max(30).optional(),
  topic: z.enum(['order', 'size', 'return', 'other']).optional(),
  message: z.string().trim().min(1).max(2000),
  // The checkbox sends its value ('yes') when ticked and nothing otherwise.
  newsletter: z.union([z.boolean(), z.literal('yes')]).optional(),
});

export default defineAction('contact-submit', {
  label: { 'en-US': 'Send contact message', 'vi-VN': 'Gửi liên hệ' },
  input,
  // Public write action: always limit per IP (perCustomer alone never limits anonymous callers).
  rateLimit: { perIp: 5, perCustomer: 5, windowSec: 600 },
  run: async ({ input }, ctx) => {
    await ctx.private.create('contactMessage', {
      name: input.name,
      email: input.email,
      phone: input.phone || null,
      topic: input.topic ?? null,
      message: input.message,
      newsletter: input.newsletter === true || input.newsletter === 'yes',
      ...(ctx.customer ? { customerId: ctx.customer.id } : {}),
    });
    return { ok: true };
  },
});
