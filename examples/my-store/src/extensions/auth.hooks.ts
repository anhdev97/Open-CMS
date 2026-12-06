import { defineAuthHooks } from "@opencloudcms/core";

// Customer account events (storefront sign-in). Hooks run after the change is committed; `beforeSignUp` may
// return a modified input or throw `AuthHookError` to refuse the sign-up.
export default defineAuthHooks({
  afterSignUp: async (customer) => {
    console.log(`[auth] customer ${customer.id} signed up`);
  },
  afterSignIn: async (customer, ctx) => {
    console.log(`[auth] customer ${customer.id} signed in (${ctx.method}, ${ctx.clientId})`);
  },
});
