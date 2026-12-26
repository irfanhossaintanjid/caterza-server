import express from "express";
import { ObjectId } from "mongodb";
import { getAuth } from "../config/auth.js";
import { getCollection } from "../config/collections.js";
import { getDB } from "../config/db.js";

const router = express.Router();
const BOOKING_STATUSES = ["pending", "confirmed", "rejected", "completed", "cancelled"];
const PAYMENT_STATUS_PRIORITY = { paid: 5, refunded: 4, pending: 3, failed: 2, unpaid: 1 };

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function toAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

function toDate(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function uniqueIdentifiers(values) {
  const identifiers = [];

  for (const value of values) {
    const plainId = toPlainId(value);
    if (!plainId) continue;
    identifiers.push(plainId);
    if (ObjectId.isValid(plainId)) identifiers.push(new ObjectId(plainId));
  }

  return [...new Map(identifiers.map((identifier) => [identifier.toString(), identifier])).values()];
}

function getAdminSessionError() {
  const error = new Error("This dashboard is available for admin accounts only.");
  error.statusCode = 403;
  return error;
}

async function getAdminSession(req) {
  const session = await getAuth().api.getSession({ headers: req.headers });
  if (!session?.user) {
    const error = new Error("You must be signed in to view the admin dashboard.");
    error.statusCode = 401;
    throw error;
  }

  if ((session.user.role || "customer").toLowerCase() !== "admin") {
    throw getAdminSessionError();
  }

  return session;
}

function buildPaymentStatusMap(payments) {
  const statusMap = new Map();

  for (const payment of payments) {
    const bookingId = toPlainId(payment.bookingId);
    const status = payment.status || "unpaid";
    const previous = statusMap.get(bookingId);
    if (!previous || (PAYMENT_STATUS_PRIORITY[status] || 0) > (PAYMENT_STATUS_PRIORITY[previous] || 0)) {
      statusMap.set(bookingId, status);
    }
  }

  return statusMap;
}

async function getUserMap(bookings) {
  const ids = uniqueIdentifiers(bookings.flatMap((booking) => [booking.customerId, booking.managerId]));
  if (!ids.length) return new Map();

  const users = await getDB().collection("user").find(
    { $or: [{ id: { $in: ids } }, { _id: { $in: ids } }] },
    { projection: { id: 1, name: 1, email: 1, image: 1, role: 1 } },
  ).toArray();

  return new Map(users.flatMap((user) => [user.id, user._id].filter(Boolean).map((id) => [toPlainId(id), user])));
}

async function getManagerProfileMap(bookings) {
  const ids = uniqueIdentifiers(bookings.map((booking) => booking.managerId));
  if (!ids.length) return new Map();

  const profiles = await getCollection("managerProfiles").find(
    { $or: [{ userId: { $in: ids } }, { _id: { $in: ids } }] },
    { projection: { userId: 1, _id: 1, businessName: 1, companyName: 1, name: 1 } },
  ).toArray();

  return new Map(profiles.flatMap((profile) => [profile.userId, profile._id].filter(Boolean).map((id) => [toPlainId(id), profile])));
}

function serializeRecentBooking(booking, userMap, managerProfileMap, paymentStatusMap) {
  const customer = userMap.get(toPlainId(booking.customerId));
  const managerProfile = managerProfileMap.get(toPlainId(booking.managerId));
  const manager = userMap.get(toPlainId(booking.managerId));
  const packageSnapshot = booking.packageSnapshot || {};

  return {
    _id: toPlainId(booking._id),
    bookingNumber: booking.bookingNumber || toPlainId(booking._id),
    customerName: customer?.name || booking.customerName || booking.customer?.name || "Customer",
    managerName: managerProfile?.businessName || managerProfile?.companyName || manager?.name || booking.managerName || "Catering manager",
    packageName: packageSnapshot.name || booking.packageName || "Catering package",
    eventDate: booking.eventDate || null,
    bookingStatus: booking.bookingStatus || "pending",
    paymentStatus: paymentStatusMap.get(toPlainId(booking._id)) || booking.paymentStatus || "unpaid",
  };
}

function buildBookingDistribution(bookings) {
  const counts = new Map(BOOKING_STATUSES.map((status) => [status, 0]));

  for (const booking of bookings) {
    const status = booking.bookingStatus || "pending";
    const normalizedStatus = ["preparation", "in_progress"].includes(status) ? "confirmed" : status;
    if (counts.has(normalizedStatus)) counts.set(normalizedStatus, counts.get(normalizedStatus) + 1);
  }

  return BOOKING_STATUSES.map((status) => ({ status, count: counts.get(status) || 0 }));
}

function buildMonthlyRevenue(payments, now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));
  const months = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index, 1));
    return {
      key: `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`,
      month: date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }),
      amount: 0,
    };
  });
  const monthMap = new Map(months.map((month) => [month.key, month]));

  for (const payment of payments) {
    const paymentDate = toDate(payment.paidAt || payment.paymentDate || payment.createdAt);
    if (!paymentDate || paymentDate < start) continue;
    const key = `${paymentDate.getUTCFullYear()}-${String(paymentDate.getUTCMonth() + 1).padStart(2, "0")}`;
    const month = monthMap.get(key);
    if (month) month.amount += toAmount(payment.amount ?? payment.totalAmount);
  }

  return months;
}

router.get("/dashboard", async (req, res, next) => {
  try {
    const session = await getAdminSession(req);
    const usersCollection = getDB().collection("user");
    const bookingsCollection = getCollection("bookings");
    const paymentsCollection = getCollection("payments");
    const packagesCollection = getCollection("packages");

    const bookingProjection = {
      customerId: 1,
      managerId: 1,
      customerName: 1,
      customer: 1,
      managerName: 1,
      packageName: 1,
      packageSnapshot: 1,
      bookingNumber: 1,
      eventDate: 1,
      bookingStatus: 1,
      paymentStatus: 1,
      createdAt: 1,
    };

    const [customerCount, managerCount, packageCount, bookingCount, completedEventCount, allBookings, paidPayments, recentBookings, popularPackages] = await Promise.all([
      usersCollection.countDocuments({ role: "customer" }),
      usersCollection.countDocuments({ role: "manager" }),
      packagesCollection.countDocuments({ isActive: { $ne: false } }),
      bookingsCollection.countDocuments({}),
      bookingsCollection.countDocuments({ bookingStatus: "completed" }),
      bookingsCollection.find({}, { projection: { bookingStatus: 1 } }).toArray(),
      paymentsCollection.find({ status: "paid" }, { projection: { amount: 1, totalAmount: 1, paidAt: 1, paymentDate: 1, createdAt: 1 } }).toArray(),
      bookingsCollection.find({}, { projection: bookingProjection }).sort({ createdAt: -1, _id: -1 }).limit(5).toArray(),
      bookingsCollection.aggregate([
        { $project: { packageName: { $ifNull: ["$packageSnapshot.name", "$packageName"] }, category: { $ifNull: ["$packageSnapshot.category", "$packageCategory"] } } },
        { $match: { packageName: { $nin: [null, ""] } } },
        { $group: { _id: "$packageName", category: { $first: "$category" }, count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
        { $limit: 5 },
      ]).toArray(),
    ]);

    const userMap = await getUserMap(recentBookings);
    const managerProfileMap = await getManagerProfileMap(recentBookings);
    const recentBookingIds = recentBookings.map((booking) => booking._id).filter(Boolean);
    const paymentDocuments = recentBookingIds.length
      ? await paymentsCollection.find({ bookingId: { $in: uniqueIdentifiers(recentBookingIds) } }, { projection: { bookingId: 1, status: 1 } }).toArray()
      : [];
    const paymentStatusMap = buildPaymentStatusMap(paymentDocuments);
    const totalRevenueReceived = paidPayments.reduce((total, payment) => total + toAmount(payment.amount ?? payment.totalAmount), 0);

    return res.status(200).json({
      data: {
        user: {
          name: session.user.name || "Caterza admin",
          email: session.user.email || "",
          image: session.user.image || null,
          role: "admin",
        },
        stats: {
          registeredCustomers: customerCount,
          cateringManagers: managerCount,
          cateringPackages: packageCount,
          totalBookings: bookingCount,
          completedEvents: completedEventCount,
          totalRevenueReceived,
        },
        bookingStatusDistribution: buildBookingDistribution(allBookings),
        monthlyRevenue: buildMonthlyRevenue(paidPayments),
        popularPackages: popularPackages.map((packageDocument) => ({
          name: packageDocument._id,
          category: packageDocument.category || "Catering",
          count: packageDocument.count,
        })),
        recentActivity: recentBookings.map((booking) => serializeRecentBooking(booking, userMap, managerProfileMap, paymentStatusMap)),
      },
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
