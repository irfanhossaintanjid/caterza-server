import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getDB } from "../config/db.js";
import { getAdminSession } from "./admin-auth.js";

const router = express.Router();
const MAX_PAGE_LIMIT = 50;
const BOOKING_STATUSES = new Set(["pending", "confirmed", "rejected", "cancelled", "preparation", "in_progress", "completed"]);
const PAYMENT_STATUSES = new Set(["unpaid", "pending", "paid", "failed", "refunded"]);
const PAYMENT_STATUS_PRIORITY = { paid: 5, refunded: 4, pending: 3, failed: 2, unpaid: 1 };
const BOOKING_PROJECTION = {
  _id: 1,
  bookingNumber: 1,
  customerId: 1,
  customerName: 1,
  customerEmail: 1,
  customer: 1,
  managerId: 1,
  managerName: 1,
  manager: 1,
  packageName: 1,
  packageImage: 1,
  packageSnapshot: 1,
  eventType: 1,
  eventCategory: 1,
  occasion: 1,
  eventDate: 1,
  eventLocation: 1,
  venue: 1,
  location: 1,
  guestCount: 1,
  numberOfGuests: 1,
  totalAmount: 1,
  pricePerPerson: 1,
  bookingStatus: 1,
  paymentStatus: 1,
  specialRequirements: 1,
  notes: 1,
  createdAt: 1,
  updatedAt: 1,
  reports: 1,
  report: 1,
  issueReport: 1,
  suspiciousActivity: 1,
  isReported: 1,
  reportReason: 1,
  reportStatus: 1,
  reportReviewed: 1,
};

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

function bookingIdQuery(id) {
  const values = identifiers(id);
  return values.length ? { _id: { $in: values } } : { _id: id };
}

function paginationQuery(query) {
  const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 6, 1), MAX_PAGE_LIMIT);
  return { page, limit };
}

function buildPaymentStatusMap(payments) {
  const statusMap = new Map();
  for (const payment of payments) {
    const bookingId = toPlainId(payment.bookingId);
    const status = payment.status || "unpaid";
    const previous = statusMap.get(bookingId);
    if (!previous || (PAYMENT_STATUS_PRIORITY[status] || 0) > (PAYMENT_STATUS_PRIORITY[previous] || 0)) statusMap.set(bookingId, status);
  }
  return statusMap;
}

async function getPeopleMaps(bookings) {
  const ids = bookings.flatMap((booking) => [booking.customerId, booking.managerId]).flatMap(identifiers);
  if (!ids.length) return { userMap: new Map(), profileMap: new Map() };
  const users = await getDB().collection("user").find(
    { $or: [{ id: { $in: ids } }, { _id: { $in: ids } }] },
    { projection: { _id: 1, id: 1, name: 1, email: 1, image: 1, role: 1 } },
  ).toArray();
  const userMap = new Map();
  for (const user of users) {
    for (const id of [user.id, user._id].filter(Boolean)) userMap.set(toPlainId(id), user);
  }
  const profiles = await getCollection("managerProfiles").find(
    { $or: [{ userId: { $in: ids } }, { _id: { $in: ids } }] },
    { projection: { userId: 1, _id: 1, businessName: 1, companyName: 1, name: 1, image: 1, logo: 1 } },
  ).toArray();
  const profileMap = new Map();
  for (const profile of profiles) {
    for (const id of [profile.userId, profile._id].filter(Boolean)) profileMap.set(toPlainId(id), profile);
  }
  return { userMap, profileMap };
}

function serializeBooking(booking, userMap, profileMap, paymentStatusMap, paymentDocument = null) {
  const bookingId = toPlainId(booking._id);
  const snapshot = booking.packageSnapshot || {};
  const customer = userMap.get(toPlainId(booking.customerId));
  const manager = userMap.get(toPlainId(booking.managerId));
  const profile = profileMap.get(toPlainId(booking.managerId));
  const paymentStatus = paymentStatusMap.get(bookingId) || booking.paymentStatus || "unpaid";
  return {
    id: bookingId,
    bookingNumber: booking.bookingNumber || bookingId,
    customer: {
      name: customer?.name || booking.customerName || booking.customer?.name || "Customer",
      email: customer?.email || booking.customerEmail || booking.customer?.email || "",
      image: customer?.image || booking.customer?.image || null,
    },
    manager: {
      name: profile?.name || manager?.name || booking.managerName || "Catering manager",
      businessName: profile?.businessName || profile?.companyName || booking.manager?.businessName || booking.manager?.companyName || "Business profile pending",
      email: manager?.email || booking.manager?.email || "",
      image: manager?.image || profile?.image || profile?.logo || null,
    },
    packageName: snapshot.name || booking.packageName || "Catering package",
    packageImage: snapshot.image || booking.packageImage || null,
    category: snapshot.category || booking.packageCategory || "Uncategorized",
    description: snapshot.description || booking.packageDescription || "",
    menuItems: Array.isArray(snapshot.menuItems) ? snapshot.menuItems : [],
    eventType: booking.eventType || booking.eventCategory || booking.occasion || "Not specified",
    eventDate: booking.eventDate || null,
    eventLocation: booking.eventLocation || booking.venue || booking.location || "Not specified",
    guestCount: booking.guestCount ?? booking.numberOfGuests ?? null,
    specialRequirements: booking.specialRequirements || booking.notes || "No special requirements added.",
    pricePerPerson: toAmount(booking.pricePerPerson ?? snapshot.pricePerPerson),
    totalAmount: toAmount(booking.totalAmount),
    bookingStatus: BOOKING_STATUSES.has(booking.bookingStatus) ? booking.bookingStatus : "pending",
    paymentStatus,
    payment: paymentDocument ? {
      transactionId: paymentDocument.transactionId || null,
      amount: toAmount(paymentDocument.amount ?? paymentDocument.totalAmount ?? booking.totalAmount),
      method: paymentDocument.method || paymentDocument.paymentMethod || null,
      date: paymentDocument.paidAt || paymentDocument.paymentDate || paymentDocument.createdAt || null,
      status: paymentDocument.status || paymentStatus,
    } : null,
    createdAt: booking.createdAt || null,
    updatedAt: booking.updatedAt || null,
  };
}

function extractReportEntries(bookings) {
  const entries = [];
  for (const booking of bookings) {
    const rawReports = Array.isArray(booking.reports) ? booking.reports : [booking.report, booking.issueReport].filter(Boolean);
    if (rawReports.length) {
      rawReports.forEach((report, index) => {
        const item = typeof report === "string" ? { reason: report } : report;
        entries.push({
          id: `${toPlainId(booking._id)}-${index}`,
          bookingId: toPlainId(booking._id),
          bookingNumber: booking.bookingNumber || toPlainId(booking._id),
          reason: item.reason || item.message || item.description || "Reported booking activity",
          reportedBy: item.reportedBy || item.source || "System",
          createdAt: item.createdAt || booking.updatedAt || booking.createdAt || null,
          reviewed: item.reviewed === true || booking.reportReviewed === true,
        });
      });
    } else if (booking.isReported === true || booking.suspiciousActivity === true || booking.reportReason) {
      entries.push({
        id: `${toPlainId(booking._id)}-0`,
        bookingId: toPlainId(booking._id),
        bookingNumber: booking.bookingNumber || toPlainId(booking._id),
        reason: booking.reportReason || "Suspicious booking activity requires review.",
        reportedBy: "System",
        createdAt: booking.updatedAt || booking.createdAt || null,
        reviewed: booking.reportReviewed === true || booking.reportStatus === "reviewed",
      });
    }
  }
  return entries;
}

async function getManagerOptions() {
  const users = await getDB().collection("user").find({ role: "manager" }, { projection: { _id: 1, id: 1, name: 1 } }).toArray();
  const profiles = await getCollection("managerProfiles").find({}, { projection: { userId: 1, _id: 1, businessName: 1, companyName: 1 } }).toArray();
  const profileMap = new Map(profiles.flatMap((profile) => [profile.userId, profile._id].filter(Boolean).map((id) => [toPlainId(id), profile])));
  return users.map((user) => {
    const id = user.id || toPlainId(user._id);
    const profile = profileMap.get(toPlainId(id));
    return { id: toPlainId(id), name: user.name || "Manager", businessName: profile?.businessName || profile?.companyName || "Business profile pending" };
  });
}

function addDateCondition(conditions, value) {
  if (!value) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return "Invalid event date filter.";
  const nextDate = new Date(date);
  nextDate.setUTCDate(nextDate.getUTCDate() + 1);
  conditions.push({ $or: [{ eventDate: { $gte: date, $lt: nextDate } }, { eventDate: new RegExp(`^${escapeRegex(value)}`) }] });
  return null;
}

router.get("/bookings", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const bookingsCollection = getCollection("bookings");
    const paymentsCollection = getCollection("payments");
    const { page, limit } = paginationQuery(req.query);
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const bookingNumber = typeof req.query.bookingNumber === "string" ? req.query.bookingNumber.trim() : "";
    const customerSearch = typeof req.query.customerSearch === "string" ? req.query.customerSearch.trim() : "";
    const managerId = typeof req.query.manager === "string" ? req.query.manager.trim() : "all";
    const bookingStatus = typeof req.query.bookingStatus === "string" ? req.query.bookingStatus.trim() : "all";
    const paymentStatus = typeof req.query.paymentStatus === "string" ? req.query.paymentStatus.trim() : "all";
    const eventDate = typeof req.query.eventDate === "string" ? req.query.eventDate.trim() : "";
    const conditions = [];

    if (managerId && managerId !== "all") conditions.push({ managerId: { $in: identifiers(managerId) } });
    if (bookingStatus !== "all") {
      if (!BOOKING_STATUSES.has(bookingStatus)) return res.status(400).json({ message: "Invalid booking status filter." });
      conditions.push({ bookingStatus });
    }
    if (paymentStatus !== "all") {
      if (!PAYMENT_STATUSES.has(paymentStatus)) return res.status(400).json({ message: "Invalid payment status filter." });
      const matchingPayments = await paymentsCollection.find({ status: paymentStatus }, { projection: { bookingId: 1 } }).toArray();
      const paymentBookingIds = matchingPayments.flatMap((payment) => identifiers(payment.bookingId));
      conditions.push(paymentStatus === "unpaid"
        ? { $and: [{ $or: [{ paymentStatus: "unpaid" }, { paymentStatus: { $exists: false } }] }, ...(paymentBookingIds.length ? [{ _id: { $nin: paymentBookingIds } }] : [])] }
        : { $or: [{ paymentStatus }, ...(paymentBookingIds.length ? [{ _id: { $in: paymentBookingIds } }] : [])] });
    }
    const dateError = addDateCondition(conditions, eventDate);
    if (dateError) return res.status(400).json({ message: dateError });

    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      const matchingUsers = await getDB().collection("user").find({ $or: [{ name: expression }, { email: expression }] }, { projection: { id: 1, _id: 1 } }).toArray();
      const peopleIds = matchingUsers.flatMap((user) => [user.id, user._id].filter(Boolean));
      conditions.push({ $or: [{ bookingNumber: expression }, { packageName: expression }, { "packageSnapshot.name": expression }, { customerName: expression }, { customerEmail: expression }, ...(peopleIds.length ? [{ customerId: { $in: peopleIds } }, { managerId: { $in: peopleIds } }] : [])] });
    }
    if (bookingNumber) conditions.push({ bookingNumber: new RegExp(escapeRegex(bookingNumber), "i") });
    if (customerSearch) {
      const expression = new RegExp(escapeRegex(customerSearch), "i");
      const matchingCustomers = await getDB().collection("user").find({ $or: [{ name: expression }, { email: expression }] }, { projection: { id: 1, _id: 1 } }).toArray();
      const customerIds = matchingCustomers.flatMap((customer) => [customer.id, customer._id].filter(Boolean));
      conditions.push({ $or: [{ customerName: expression }, { customerEmail: expression }, ...(customerIds.length ? [{ customerId: { $in: customerIds } }] : [])] });
    }

    const filter = conditions.length === 0 ? {} : conditions.length === 1 ? conditions[0] : { $and: conditions };
    const totalBookings = await bookingsCollection.countDocuments(filter);
    const totalPages = totalBookings === 0 ? 0 : Math.ceil(totalBookings / limit);
    const currentPage = totalPages === 0 ? 1 : Math.min(page, totalPages);
    const [bookingDocuments, allBookings, managerOptions] = await Promise.all([
      bookingsCollection.find(filter, { projection: BOOKING_PROJECTION }).sort({ createdAt: -1, _id: -1 }).skip((currentPage - 1) * limit).limit(limit).toArray(),
      bookingsCollection.find({}, { projection: { bookingStatus: 1, _id: 1, bookingNumber: 1, reports: 1, report: 1, issueReport: 1, suspiciousActivity: 1, isReported: 1, reportReason: 1, reportReviewed: 1, reportStatus: 1, updatedAt: 1, createdAt: 1 } }).toArray(),
      getManagerOptions(),
    ]);
    const allPaymentDocuments = allBookings.length ? await paymentsCollection.find({ bookingId: { $in: allBookings.flatMap((booking) => identifiers(booking._id)) } }, { projection: { bookingId: 1, status: 1 } }).toArray() : [];
    const paymentStatusMap = buildPaymentStatusMap(allPaymentDocuments);
    const people = await getPeopleMaps(bookingDocuments);
    const reportedIssues = extractReportEntries(allBookings).filter((item) => !item.reviewed).slice(0, 10);

    return res.status(200).json({
      data: bookingDocuments.map((booking) => serializeBooking(booking, people.userMap, people.profileMap, paymentStatusMap)),
      stats: {
        totalBookings: allBookings.length,
        pendingBookings: allBookings.filter((booking) => booking.bookingStatus === "pending").length,
        confirmedBookings: allBookings.filter((booking) => ["confirmed", "preparation", "in_progress"].includes(booking.bookingStatus)).length,
        completedEvents: allBookings.filter((booking) => booking.bookingStatus === "completed").length,
      },
      filters: { managers: managerOptions },
      reportedIssues,
      pagination: { totalBookings, currentPage, totalPages, limit },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/bookings/:id", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const booking = await getCollection("bookings").findOne(bookingIdQuery(req.params.id), { projection: BOOKING_PROJECTION });
    if (!booking) return res.status(404).json({ message: "Booking not found." });
    const paymentDocuments = await getCollection("payments").find({ bookingId: { $in: identifiers(booking._id) } }).sort({ createdAt: -1, _id: -1 }).toArray();
    const paymentStatusMap = buildPaymentStatusMap(paymentDocuments);
    const people = await getPeopleMaps([booking]);
    return res.status(200).json({ data: serializeBooking(booking, people.userMap, people.profileMap, paymentStatusMap, paymentDocuments[0] || null) });
  } catch (error) {
    return next(error);
  }
});

router.patch("/bookings/:id/report", async (req, res, next) => {
  try {
    const session = await getAdminSession(req);
    if (req.body?.reviewed !== true) return res.status(400).json({ message: "reviewed must be true." });
    const result = await getCollection("bookings").updateOne(
      bookingIdQuery(req.params.id),
      { $set: { reportReviewed: true, reportStatus: "reviewed", reportReviewedAt: new Date(), reportReviewedBy: session.user.id, updatedAt: new Date() } },
    );
    if (!result.matchedCount) return res.status(404).json({ message: "Booking report not found." });
    return res.status(200).json({ message: "Report marked as reviewed." });
  } catch (error) {
    return next(error);
  }
});

export default router;
