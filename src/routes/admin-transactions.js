import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getDB } from "../config/db.js";
import {
  aggregateCompletedAwaitingPayment,
  aggregateMonthlyRevenue,
  aggregatePaymentSummary,
} from "../lib/analytics-pipelines.js";
import { getAdminSession } from "./admin-auth.js";

const router = express.Router();
const MAX_PAGE_LIMIT = 50;
const PAYMENT_STATUSES = new Set(["pending", "paid", "failed", "refunded"]);

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function toAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function identifiers(value) {
  const plainId = toPlainId(value);
  if (!plainId) return [];
  return ObjectId.isValid(plainId) ? [plainId, new ObjectId(plainId)] : [plainId];
}

function paginationQuery(query) {
  const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 6, 1), MAX_PAGE_LIMIT);
  return { page, limit };
}

function paymentStatus(payment) {
  return PAYMENT_STATUSES.has(payment?.status) ? payment.status : "pending";
}

function paymentDate(payment) {
  return payment?.paidAt || payment?.paymentDate || payment?.createdAt || null;
}

function dateCondition(value, fields) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const start = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime())) return null;
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  const prefix = new RegExp(`^${escapeRegex(value)}`);
  return {
    $or: fields.flatMap((field) => [{ [field]: { $gte: start, $lt: end } }, { [field]: prefix }]),
  };
}

async function getPeopleMaps(bookings) {
  const ids = bookings.flatMap((booking) => [booking.customerId, booking.managerId]).flatMap(identifiers);
  if (!ids.length) return { userMap: new Map(), profileMap: new Map() };

  const users = await getDB().collection("user").find(
    { $or: [{ id: { $in: ids } }, { _id: { $in: ids } }] },
    { projection: { _id: 1, id: 1, name: 1, email: 1, image: 1 } },
  ).toArray();
  const userMap = new Map();
  for (const user of users) {
    for (const id of [user.id, user._id].filter(Boolean)) userMap.set(toPlainId(id), user);
  }

  const profiles = await getCollection("managerProfiles").find(
    { $or: [{ userId: { $in: ids } }, { _id: { $in: ids } }] },
    { projection: { userId: 1, _id: 1, businessName: 1, companyName: 1, name: 1 } },
  ).toArray();
  const profileMap = new Map();
  for (const profile of profiles) {
    for (const id of [profile.userId, profile._id].filter(Boolean)) profileMap.set(toPlainId(id), profile);
  }

  return { userMap, profileMap };
}

function serializeTransaction(payment, booking, userMap, profileMap) {
  const customer = userMap.get(toPlainId(booking?.customerId));
  const manager = userMap.get(toPlainId(booking?.managerId));
  const profile = profileMap.get(toPlainId(booking?.managerId));
  const snapshot = booking?.packageSnapshot || {};
  const transactionId = payment.transactionId || `TXN-${toPlainId(payment._id)}`;

  return {
    id: toPlainId(payment._id),
    transactionId,
    bookingId: toPlainId(payment.bookingId),
    bookingNumber: booking?.bookingNumber || toPlainId(payment.bookingId),
    customer: {
      name: customer?.name || booking?.customerName || booking?.customer?.name || "Customer",
      email: customer?.email || booking?.customerEmail || booking?.customer?.email || "",
      image: customer?.image || booking?.customer?.image || null,
    },
    manager: {
      name: manager?.name || booking?.managerName || "Catering manager",
      businessName: profile?.businessName || profile?.companyName || booking?.manager?.businessName || "Business profile pending",
    },
    packageName: snapshot.name || booking?.packageName || "Catering package",
    amount: toAmount(payment.amount ?? payment.totalAmount ?? booking?.totalAmount),
    method: payment.paymentMethod || payment.method || payment.gateway || payment.provider || "Not specified",
    paymentDate: paymentDate(payment),
    status: paymentStatus(payment),
  };
}

function serializeAwaitingBooking(booking, userMap, profileMap) {
  const customer = userMap.get(toPlainId(booking.customerId));
  const manager = userMap.get(toPlainId(booking.managerId));
  const profile = profileMap.get(toPlainId(booking.managerId));
  const snapshot = booking.packageSnapshot || {};

  return {
    id: toPlainId(booking._id),
    bookingNumber: booking.bookingNumber || toPlainId(booking._id),
    customerName: customer?.name || booking.customerName || booking.customer?.name || "Customer",
    managerName: profile?.businessName || profile?.companyName || manager?.name || booking.managerName || "Catering manager",
    packageName: snapshot.name || booking.packageName || "Catering package",
    eventDate: booking.eventDate || null,
    amount: toAmount(booking.totalAmount),
    paymentStatus: booking.effectivePaymentStatus || booking.paymentStatus || "unpaid",
  };
}

router.get("/transactions", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const paymentsCollection = getCollection("payments");
    const bookingsCollection = getCollection("bookings");
    const { page, limit } = paginationQuery(req.query);
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const transactionId = typeof req.query.transactionId === "string" ? req.query.transactionId.trim() : "";
    const bookingNumber = typeof req.query.bookingNumber === "string" ? req.query.bookingNumber.trim() : "";
    const customerSearch = typeof req.query.customerSearch === "string" ? req.query.customerSearch.trim() : "";
    const managerId = typeof req.query.manager === "string" ? req.query.manager.trim() : "all";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "all";
    const method = typeof req.query.method === "string" ? req.query.method.trim() : "all";
    const paymentDateFilter = typeof req.query.paymentDate === "string" ? req.query.paymentDate.trim() : "";

    if (status !== "all" && !PAYMENT_STATUSES.has(status)) return res.status(400).json({ message: "Invalid payment status filter." });
    if (paymentDateFilter && !dateCondition(paymentDateFilter, ["paidAt", "paymentDate", "createdAt"])) {
      return res.status(400).json({ message: "Invalid payment date filter." });
    }

    const paymentConditions = [];
    if (status !== "all") paymentConditions.push({ status });
    if (method !== "all") {
      const methodExpression = new RegExp(`^${escapeRegex(method)}$`, "i");
      paymentConditions.push({ $or: [{ method: methodExpression }, { paymentMethod: methodExpression }, { gateway: methodExpression }, { provider: methodExpression }] });
    }
    if (transactionId) {
      const expression = new RegExp(escapeRegex(transactionId), "i");
      paymentConditions.push({ $or: [{ transactionId: expression }, ...(ObjectId.isValid(transactionId) ? [{ _id: new ObjectId(transactionId) }] : [])] });
    }
    const paymentDateQuery = dateCondition(paymentDateFilter, ["paidAt", "paymentDate", "createdAt"]);
    if (paymentDateQuery) paymentConditions.push(paymentDateQuery);

    const bookingConditions = [];
    if (managerId && managerId !== "all") bookingConditions.push({ managerId: { $in: identifiers(managerId) } });
    if (bookingNumber) bookingConditions.push({ bookingNumber: new RegExp(escapeRegex(bookingNumber), "i") });
    if (customerSearch) {
      const expression = new RegExp(escapeRegex(customerSearch), "i");
      const matchingCustomers = await getDB().collection("user").find({ $or: [{ name: expression }, { email: expression }] }, { projection: { id: 1, _id: 1 } }).toArray();
      const customerIds = matchingCustomers.flatMap((customer) => [customer.id, customer._id].filter(Boolean));
      bookingConditions.push({ $or: [{ customerName: expression }, { customerEmail: expression }, ...(customerIds.length ? [{ customerId: { $in: customerIds } }] : [])] });
    }
    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      const matchingPeople = await getDB().collection("user").find({ $or: [{ name: expression }, { email: expression }] }, { projection: { id: 1, _id: 1 } }).toArray();
      const peopleIds = matchingPeople.flatMap((person) => [person.id, person._id].filter(Boolean));
      bookingConditions.push({ $or: [{ bookingNumber: expression }, { packageName: expression }, { "packageSnapshot.name": expression }, { customerName: expression }, { customerEmail: expression }, ...(peopleIds.length ? [{ customerId: { $in: peopleIds } }, { managerId: { $in: peopleIds } }] : [])] });
      paymentConditions.push({ $or: [{ transactionId: expression }, { method: expression }, { paymentMethod: expression }, { gateway: expression }, { provider: expression }] });
    }

    const [paymentSummary, monthlyRevenue, awaitingResult, managers, profiles] = await Promise.all([
      aggregatePaymentSummary(paymentsCollection),
      aggregateMonthlyRevenue(paymentsCollection),
      aggregateCompletedAwaitingPayment(bookingsCollection, {}, { limit: 10 }),
      getDB().collection("user").find({ role: "manager" }, { projection: { _id: 1, id: 1, name: 1 } }).toArray(),
      getCollection("managerProfiles").find({}, { projection: { userId: 1, _id: 1, businessName: 1, companyName: 1 } }).toArray(),
    ]);

    const stats = {
      totalRevenueReceived: paymentSummary.totalRevenueReceived,
      successfulTransactions: paymentSummary.successfulTransactions,
      pendingTransactions: paymentSummary.pendingTransactions,
      failedTransactions: paymentSummary.failedTransactions,
      refundedTransactions: paymentSummary.refundedTransactions,
    };
    const profileMap = new Map(profiles.flatMap((profile) => [profile.userId, profile._id].filter(Boolean).map((id) => [toPlainId(id), profile])));
    const filtersPayload = {
      managers: managers.map((manager) => ({
        id: toPlainId(manager.id || manager._id),
        name: manager.name || "Manager",
        businessName: profileMap.get(toPlainId(manager.id || manager._id))?.businessName || profileMap.get(toPlainId(manager.id || manager._id))?.companyName || "Business profile pending",
      })),
      methods: paymentSummary.methods,
    };

    if (bookingConditions.length) {
      const bookingFilter = bookingConditions.length === 1 ? bookingConditions[0] : { $and: bookingConditions };
      const matchingBookings = await bookingsCollection.find(bookingFilter, { projection: { _id: 1 } }).toArray();
      const bookingIds = matchingBookings.flatMap((booking) => identifiers(booking._id));
      if (!bookingIds.length) {
        const awaitingPeople = await getPeopleMaps(awaitingResult.bookings);
        return res.status(200).json({
          data: [],
          stats,
          monthlyRevenue,
          awaitingPayment: awaitingResult.bookings.map((booking) => serializeAwaitingBooking(booking, awaitingPeople.userMap, awaitingPeople.profileMap)),
          filters: filtersPayload,
          pagination: { totalTransactions: 0, currentPage: 1, totalPages: 0, limit },
        });
      }
      paymentConditions.push({ bookingId: { $in: bookingIds } });
    }

    const paymentFilter = paymentConditions.length === 0 ? {} : paymentConditions.length === 1 ? paymentConditions[0] : { $and: paymentConditions };
    const totalTransactions = await paymentsCollection.countDocuments(paymentFilter);
    const totalPages = totalTransactions === 0 ? 0 : Math.ceil(totalTransactions / limit);
    const currentPage = totalPages === 0 ? 1 : Math.min(page, totalPages);

    const paymentDocuments = totalTransactions
      ? await paymentsCollection
        .find(paymentFilter)
        .sort({ paidAt: -1, paymentDate: -1, createdAt: -1, _id: -1 })
        .skip((currentPage - 1) * limit)
        .limit(limit)
        .toArray()
      : [];

    const bookingLookupIds = paymentDocuments.flatMap((payment) => identifiers(payment.bookingId));
    const bookingDocuments = bookingLookupIds.length
      ? await bookingsCollection.find({ _id: { $in: bookingLookupIds } }).toArray()
      : [];
    const bookingMap = new Map(bookingDocuments.map((booking) => [toPlainId(booking._id), booking]));

    const [people, awaitingPeople] = await Promise.all([
      getPeopleMaps(bookingDocuments),
      getPeopleMaps(awaitingResult.bookings),
    ]);

    return res.status(200).json({
      data: paymentDocuments.map((payment) => serializeTransaction(payment, bookingMap.get(toPlainId(payment.bookingId)), people.userMap, people.profileMap)),
      stats,
      monthlyRevenue,
      awaitingPayment: awaitingResult.bookings.map((booking) => serializeAwaitingBooking(booking, awaitingPeople.userMap, awaitingPeople.profileMap)),
      filters: filtersPayload,
      pagination: { totalTransactions, currentPage, totalPages, limit },
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
