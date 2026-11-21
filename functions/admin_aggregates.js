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

const _Timestamp = () => require("firebase-admin/firestore").Timestamp;
const _okMs = (n) => Number.isFinite(n) && n > 946684800000 && n < 4102444800000; // 2000..2100

// Overview tiles. Client sends its own day/month boundaries (ms) so "today" and
// "this month" match the admin's local calendar, exactly as the old listeners did.
async function overviewTotals(db, { todayStartMs, monthStartMs, monthBoundsMs }) {
  const errors = [];
  const TS = _Timestamp();
  const t = {};
  const jobs = [];
  jobs.push((async () => { t.onlineDoctors = await _safe("onlineDoctors", () => _count(db.collection("doctors").where("isOnline", "==", true)), errors); })());
  jobs.push((async () => { t.openTickets = await _safe("openTickets", () => _count(db.collection("support_tickets").where("status", "==", "open")), errors); })());
  jobs.push((async () => { t.activeCalls = await _safe("activeCalls", () => _count(db.collection("consultations").where("status", "in", ["pending", "ongoing", "active", "scheduled_waiting"])), errors); })());
  if (_okMs(todayStartMs)) {
    jobs.push((async () => { t.todayAppointments = await _safe("todayAppointments", () => _count(db.collection("appointments").where("createdAt", ">=", TS.fromMillis(todayStartMs))), errors); })());
  }
  if (_okMs(monthStartMs)) {
    jobs.push((async () => {
      t.monthRevenue = await _safe("monthRevenue", () => _sum(
        db.collection("payments").where("status", "in", ["completed", "success", "paid"]).where("createdAt", ">=", TS.fromMillis(monthStartMs)), "amount"), errors);
    })());
  }
  if (Array.isArray(monthBoundsMs) && monthBoundsMs.length >= 2 && monthBoundsMs.length <= 13 && monthBoundsMs.every(_okMs)) {
    jobs.push((async () => {
      const months = [];
      for (let i = 0; i < monthBoundsMs.length - 1; i++) {
        const total = await _safe("monthlyRevenue" + i, () => _sum(
          db.collection("payments").where("createdAt", ">=", TS.fromMillis(monthBoundsMs[i])).where("createdAt", "<", TS.fromMillis(monthBoundsMs[i + 1])), "amount"), errors);
        months.push(total);
      }
      t.monthlyRevenue = months; // one entry per month, null if that month failed
    })());
  }
  await Promise.all(jobs);
  return { totals: t, errors };
}

async function requestCounts(db) {
  const errors = [];
  const c = {};
  const col = db.collection("service_requests");
  await Promise.all(["pending", "accepted", "assigned", "in_progress", "completed", "rejected"].map(async (s) => {
    c[s] = await _safe(s, () => _count(col.where("status", "==", s)), errors);
  }));
  return { counts: c, errors };
}

async function feedbackTotals(db) {
  const errors = [];
  const t = {};
  const col = db.collection("feedbacks");
  await Promise.all([
    (async () => { t.total = await _safe("total", () => _count(col), errors); })(),
    (async () => { t.immediate = await _safe("immediate", () => _count(col.where("type", "==", "immediate")), errors); })(),
    (async () => { t.followup = await _safe("followup", () => _count(col.where("type", "==", "followup")), errors); })(),
    (async () => {
      t.rated = await _safe("rated", () => _count(col.where("rating", ">", 0)), errors);
      t.ratingSum = await _safe("ratingSum", () => _sum(col.where("rating", ">", 0), "rating"), errors);
    })(),
  ]);
  return { totals: t, errors };
}

async function nutritionCounts(db) {
  const errors = [];
  const t = {};
  await Promise.all([
    (async () => { t.nutritionists = await _safe("nutritionists", () => _count(db.collection("nutritionists")), errors); })(),
    (async () => { t.appointments = await _safe("appointments", () => _count(db.collection("nutrition_appointments")), errors); })(),
    (async () => { t.pending = await _safe("pending", () => _count(db.collection("nutrition_appointments").where("status", "==", "pending")), errors); })(),
    (async () => { t.goals = await _safe("goals", () => _count(db.collection("nutrition_goals").where("isActive", "==", true)), errors); })(),
  ]);
  return { totals: t, errors };
}

module.exports = { appointmentCounts, financeTotals, overviewTotals, requestCounts, feedbackTotals, nutritionCounts };
