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

test("overviewTotals returns month, per-month and today totals; ignores bad bounds", async () => {
  const { overviewTotals } = require("../../admin_aggregates");
  const db = stubDb({
    count: (n) => (n === "appointments" ? 7 : 3),
    sum: (_n, f) => (f.length === 2 && f[0][0] === "status" ? 500 : 10),
  });
  const base = Date.UTC(2026, 5, 1);
  const bounds = [0, 1, 2, 3, 4, 5, 6].map((i) => base + i * 30 * 86400000);
  const { totals, errors } = await overviewTotals(db, { todayStartMs: base, monthStartMs: base, monthBoundsMs: bounds });
  assert.strictEqual(errors.length, 0);
  assert.strictEqual(totals.todayAppointments, 7);
  assert.strictEqual(totals.monthRevenue, 500);
  assert.strictEqual(totals.monthlyRevenue.length, 6);
  const bad = await overviewTotals(db, { todayStartMs: NaN, monthStartMs: 5, monthBoundsMs: [1, 2] });
  assert.strictEqual(bad.totals.todayAppointments, undefined);
  assert.strictEqual(bad.totals.monthRevenue, undefined);
  assert.strictEqual(bad.totals.monthlyRevenue, undefined);
});

test("feedbackTotals and requestCounts and nutritionCounts", async () => {
  const { feedbackTotals, requestCounts, nutritionCounts } = require("../../admin_aggregates");
  const db = stubDb({ count: () => 4, sum: () => 18 });
  const f = await feedbackTotals(db);
  assert.deepStrictEqual(f.totals, { total: 4, immediate: 4, followup: 4, rated: 4, ratingSum: 18 });
  const r = await requestCounts(db);
  assert.strictEqual(r.counts.in_progress, 4);
  assert.strictEqual(Object.keys(r.counts).length, 6);
  const n = await nutritionCounts(db);
  assert.deepStrictEqual(n.totals, { nutritionists: 4, appointments: 4, pending: 4, goals: 4 });
});
