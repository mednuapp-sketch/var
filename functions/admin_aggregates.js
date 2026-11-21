"use strict";
// Server-side totals for the admin panel, so it no longer has to download whole
// collections (payments, refunds, appointments) just to show a number.
// Uses Firestore aggregation queries (count/sum): billed ~1 read per 1000
// matched index entries instead of one read per document.
//
// Each total is computed independently; a total whose query fails (for
// example a composite index that is still building) comes back as null so the
// panel can show "—" or fall back, instead of the whole call failing.

const APPT_STATUSES = ["pending", "confirmed", "completed", "cancelled"];

async function _count(q) {
  const agg = await q.count().get();
  return agg.data().count;
}

async function _sum(q, field) {
  const { AggregateField } = require("firebase-admin/firestore");
  const agg = await q.aggregate({ total: AggregateField.sum(field) }).get();
  return Number(agg.data().total) || 0;
}

async function _safe(label, fn, errors) {
  try {
    return await fn();
  } catch (err) {
    errors.push({ label, message: err && err.message ? String(err.message).slice(0, 200) : "failed" });
    return null;
  }
}

async function appointmentCounts(db, today) {
  const errors = [];
  const out = {};
  const col = db.collection("appointments");
  await Promise.all([
    ...APPT_STATUSES.map(async (s) => { out[s] = await _safe(s, () => _count(col.where("status", "==", s)), errors); }),
    (async () => { out.today = await _safe("today", () => _count(col.where("date", "==", today)), errors); })(),
  ]);
  return { counts: out, errors };
}

async function financeTotals(db) {
  const errors = [];
  const pay = db.collection("payments");
  const completed = () => pay.where("status", "==", "completed");
  const t = {};
  await Promise.all([
    (async () => { t.totalRevenue = await _safe("totalRevenue", () => _sum(completed(), "paidAmount"), errors); })(),
    (async () => { t.platformFee = await _safe("platformFee", () => _sum(completed(), "platformFee"), errors); })(),
    (async () => {
      t.pendingSettlement = await _safe("pendingSettlement", async () => {
        const [a, b] = await Promise.all([
          _sum(pay.where("settlementStatus", "==", "pending"), "providerAmount"),
          _sum(pay.where("settlementStatus", "==", "eligible"), "providerAmount"),
        ]);
        return Math.round((a + b) * 100) / 100;
      }, errors);
    })(),
    (async () => { t.couponCost = await _safe("couponCost", () => _sum(pay.where("discount", ">", 0), "discount"), errors); })(),
    (async () => { t.failedCount = await _safe("failedCount", () => _count(pay.where("status", "==", "failed")), errors); })(),
    (async () => { t.paidSettlement = await _safe("paidSettlement", () => _sum(db.collection("settlements").where("status", "==", "paid"), "totalAmount"), errors); })(),
    (async () => { t.refundsTotal = await _safe("refundsTotal", () => _sum(db.collection("refunds"), "amount"), errors); })(),
  ]);
  return { totals: t, errors };
}

module.exports = { appointmentCounts, financeTotals };
