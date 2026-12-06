import { defineHooks } from "@opencloudcms/core";

export default defineHooks("order", {
  // Runs after the order is committed (POST /api/store/orders, scripts/seed-orders.ts, the admin).
  // A real shop would send the confirmation email or notify the warehouse here.
  afterCreate: async (entry, ctx) => {
    const by = ctx.actor.kind === "system" ? "system" : `${ctx.actor.kind} ${ctx.actor.id}`;
    console.log(`[hooks] order ${String(entry.code)} created by ${by}`);
  },
});
