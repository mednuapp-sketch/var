"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { appointmentCounts, financeTotals } = require("../../admin_aggregates");

// Minimal stub of the Firestore query surface the module uses.
function stubDb(handlers) {
  const mk = (name, filters) => ({
    where: (f, op, v) => mk(name, [...filters, [f, op, v]]),
    count: () => ({ get: async () => ({ data: () => ({ count: handlers.count(name, filters) }) }) }),
    aggregate: (spec) => ({ get: async () => ({ data: () => ({ total: handlers.sum(name, filters, spec) }) }) }),
  });
  return { collection: (n) => mk(n, []) };
}

test("appointmentCounts returns per-status counts and today", async () => {
  const db = stubDb({
    count: (_n, f) => (f[0][0] === "status" ? { pending: 3, confirmed: 2, completed: 5, cancelled: 1 }[f[0][2]] : 4),
  });
  const { counts, errors } = await appointmentCounts(db, "2026-11-21");
  assert.deepStrictEqual(counts, { pending: 3, confirmed: 2, completed: 5, cancelled: 1, today: 4 });
  assert.strictEqual(errors.length, 0);
});

test("a failing total becomes null and is reported, others still return", async () => {
  const db = stubDb({
    count: (_n, f) => { if (f[0][2] === "confirmed") throw new Error("index building"); return 1; },
  });
  const { counts, errors } = await appointmentCounts(db, "2026-11-21");
  assert.strictEqual(counts.confirmed, null);
  assert.strictEqual(counts.pending, 1);
  assert.strictEqual(errors.length, 1);
  assert.match(errors[0].message, /index building/);
});

test("financeTotals sums and combines pending+eligible", async () => {
  const db = stubDb({
    count: () => 2,
    sum: (name, f) => {
      if (name === "payments" && f[0][0] === "settlementStatus") return f[0][2] === "pending" ? 100.1 : 50.2;
      if (name === "payments" && f[0][0] === "status") return 1000;
      if (name === "payments") return 30; // discount
      if (name === "settlements") return 400;
      return 70; // refunds
    },
  });
  const { totals, errors } = await financeTotals(db);
  assert.strictEqual(errors.length, 0);
  assert.strictEqual(totals.pendingSettlement, 150.3);
  assert.strictEqual(totals.totalRevenue, 1000);
  assert.strictEqual(totals.failedCount, 2);
  assert.strictEqual(totals.paidSettlement, 400);
  assert.strictEqual(totals.refundsTotal, 70);
  assert.strictEqual(totals.couponCost, 30);
});
