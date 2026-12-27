import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getDB } from "../config/db.js";
import {
  aggregateBookingDistribution,
  aggregateBookingsPerManager,
  aggregateCompletedAwaitingPayment,
  aggregateMonthlyRevenue,
  aggregatePaymentSummary,
  aggregatePlatformStats,
  aggregatePopularPackages,
} from "../lib/analytics-pipelines.js";
import { getAdminSession } from "./admin-auth.js";

const router = express.Router();
const PAYMENT_STATUS_PRIORITY = { paid: 5, refunded: 4, pending: 3, failed: 2, unpaid: 1 };

function toPlainId(value) {
  return value?.toString?.() ?? value;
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

async function getUserMap(rawIds) {
  const ids = uniqueIdentifiers(rawIds);
  if (!ids.length) return new Map();

  const users = await getDB().collection("user").find(
    { $or: [{ id: { $in: ids } }, { _id: { $in: ids } }] },
    { projection: { id: 1, name: 1, email: 1, image: 1, role: 1 } },
  ).toArray();

  return new Map(users.flatMap((user) => [user.id, user._id].filter(Boolean).map((id) => [toPlainId(id), user])));
}

async function getManagerProfileMap(rawIds) {
  const ids = uniqueIdentifiers(rawIds);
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

    const [
      platformStats,
      bookingStatusDistribution,
      paymentSummary,
      monthlyRevenue,
      popularPackages,
      bookingsPerManagerRows,
      awaitingPayment,
      recentBookings,
    ] = await Promise.all([
      aggregatePlatformStats({ usersCollection, packagesCollection, bookingsCollection }),
      aggregateBookingDistribution(bookingsCollection),
      aggregatePaymentSummary(paymentsCollection),
      aggregateMonthlyRevenue(paymentsCollection),
      aggregatePopularPackages(bookingsCollection, 5),
      aggregateBookingsPerManager(bookingsCollection),
      aggregateCompletedAwaitingPayment(bookingsCollection, {}, { limit: 10 }),
      bookingsCollection.find({}, { projection: bookingProjection }).sort({ createdAt: -1, _id: -1 }).limit(5).toArray(),
    ]);

    const referencedUserIds = [
      ...recentBookings.flatMap((booking) => [booking.customerId, booking.managerId]),
      ...bookingsPerManagerRows.map((row) => row._id),
      ...awaitingPayment.bookings.flatMap((booking) => [booking.customerId, booking.managerId]),
    ];
    const referencedManagerIds = [
      ...recentBookings.map((booking) => booking.managerId),
      ...bookingsPerManagerRows.map((row) => row._id),
      ...awaitingPayment.bookings.map((booking) => booking.managerId),
    ];

    const [userMap, managerProfileMap] = await Promise.all([
      getUserMap(referencedUserIds),
      getManagerProfileMap(referencedManagerIds),
    ]);

    const recentBookingIds = recentBookings.map((booking) => booking._id).filter(Boolean);
    const paymentDocuments = recentBookingIds.length
      ? await paymentsCollection.find(
        { bookingId: { $in: uniqueIdentifiers(recentBookingIds) } },
        { projection: { bookingId: 1, status: 1 } },
      ).toArray()
      : [];
    const paymentStatusMap = buildPaymentStatusMap(paymentDocuments);

    return res.status(200).json({
      data: {
        user: {
          name: session.user.name || "Caterza admin",
          email: session.user.email || "",
          image: session.user.image || null,
          role: "admin",
        },
        stats: {
          registeredCustomers: platformStats.registeredCustomers,
          cateringManagers: platformStats.cateringManagers,
          cateringPackages: platformStats.cateringPackages,
          totalBookings: platformStats.totalBookings,
          completedEvents: platformStats.completedEvents,
          totalRevenueReceived: paymentSummary.totalRevenueReceived,
          awaitingPaymentCount: awaitingPayment.count,
          awaitingPaymentAmount: awaitingPayment.totalAmount,
        },
        bookingStatusDistribution,
        monthlyRevenue,
        popularPackages: popularPackages.map((packageDocument) => ({
          name: packageDocument._id,
          category: packageDocument.category || "Catering",
          count: packageDocument.count,
        })),
        bookingsPerManager: bookingsPerManagerRows.map((row) => {
          const manager = userMap.get(toPlainId(row._id));
          const profile = managerProfileMap.get(toPlainId(row._id));
          return {
            managerId: toPlainId(row._id),
            name: manager?.name || "Catering manager",
            businessName: profile?.businessName || profile?.companyName || "Business profile pending",
            totalBookings: row.totalBookings,
            confirmedBookings: row.confirmedBookings,
            completedEvents: row.completedEvents,
          };
        }),
        awaitingPayment: {
          count: awaitingPayment.count,
          totalAmount: awaitingPayment.totalAmount,
          bookings: awaitingPayment.bookings.map((booking) => {
            const customer = userMap.get(toPlainId(booking.customerId));
            const manager = userMap.get(toPlainId(booking.managerId));
            const profile = managerProfileMap.get(toPlainId(booking.managerId));
            return {
              _id: toPlainId(booking._id),
              bookingNumber: booking.bookingNumber || toPlainId(booking._id),
              customerName: customer?.name || booking.customerName || "Customer",
              managerName: profile?.businessName || profile?.companyName || manager?.name || booking.managerName || "Catering manager",
              packageName: booking.packageSnapshot?.name || booking.packageName || "Catering package",
              eventDate: booking.eventDate || null,
              totalAmount: Number(booking.totalAmount) || 0,
              paymentStatus: booking.effectivePaymentStatus || booking.paymentStatus || "unpaid",
            };
          }),
        },
        recentActivity: recentBookings.map((booking) => serializeRecentBooking(booking, userMap, managerProfileMap, paymentStatusMap)),
      },
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
