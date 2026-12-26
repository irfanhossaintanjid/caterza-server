import express from "express";
import { ObjectId } from "mongodb";
import { getAuth } from "../config/auth.js";
import { getCollection } from "../config/collections.js";
import { getDB } from "../config/db.js";

const router = express.Router();
const BOOKING_STATUSES = new Set(["pending", "confirmed", "rejected", "cancelled", "preparation", "in_progress", "completed"]);
const UPCOMING_STATUSES = new Set(["confirmed", "preparation", "in_progress"]);

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function toAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

function managerIdentifiers(userId) {
  const identifiers = [userId];
  if (ObjectId.isValid(userId)) identifiers.push(new ObjectId(userId));
  return identifiers;
}

function managerFilter(userId) {
  return { managerId: { $in: managerIdentifiers(userId) } };
}

function paymentStatusPriority(status) {
  return { paid: 5, refunded: 4, pending: 3, failed: 2, unpaid: 1 }[status] || 0;
}

function buildPaymentStatusMap(payments) {
  const statuses = new Map();

  for (const payment of payments) {
    const bookingId = toPlainId(payment.bookingId);
    const status = payment.status || "unpaid";
    const currentStatus = statuses.get(bookingId);
    if (!currentStatus || paymentStatusPriority(status) > paymentStatusPriority(currentStatus)) {
      statuses.set(bookingId, status);
    }
  }

  return statuses;
}

function getPaymentBookingIds(bookings) {
  const ids = bookings.flatMap((booking) => {
    const plainId = toPlainId(booking._id);
    return ObjectId.isValid(plainId) ? [plainId, new ObjectId(plainId)] : [plainId];
  });

  return [...new Map(ids.map((id) => [id.toString(), id])).values()];
}

function serializeCustomer(userDocument, booking) {
  return {
    name: userDocument?.name || booking.customerName || booking.customer?.name || "Customer",
    email: userDocument?.email || booking.customerEmail || booking.customer?.email || null,
    image: userDocument?.image || booking.customer?.image || null,
  };
}

function serializeBooking(booking, paymentStatusByBooking, userMap) {
  const bookingId = toPlainId(booking._id);
  const packageSnapshot = booking.packageSnapshot || {};
  const paymentStatus = paymentStatusByBooking.get(bookingId) || booking.paymentStatus || "unpaid";
  const customer = serializeCustomer(userMap.get(toPlainId(booking.customerId)), booking);

  return {
    _id: bookingId,
    bookingNumber: booking.bookingNumber || bookingId,
    customer,
    packageName: packageSnapshot.name || booking.packageName || "Catering package",
    packageImage: packageSnapshot.image || booking.packageImage || null,
    eventDate: booking.eventDate || null,
    eventLocation: booking.eventLocation || booking.venue || booking.location || "Location not provided",
    guestCount: booking.guestCount ?? booking.numberOfGuests ?? null,
    totalAmount: toAmount(booking.totalAmount),
    bookingStatus: BOOKING_STATUSES.has(booking.bookingStatus) ? booking.bookingStatus : "pending",
    paymentStatus,
    createdAt: booking.createdAt || null,
  };
}

async function getManagerSession(req) {
  const session = await getAuth().api.getSession({ headers: req.headers });

  if (!session?.user) {
    return { error: { status: 401, message: "You must be signed in to view the manager dashboard." } };
  }

  if ((session.user.role || "customer").toLowerCase() !== "manager") {
    return { error: { status: 403, message: "This dashboard is available for manager accounts only." } };
  }

  return { session };
}

function getManagerProfileQuery(userId) {
  const identifiers = managerIdentifiers(userId);
  return { $or: [{ userId: { $in: identifiers } }, { _id: { $in: identifiers } }] };
}

function serializeManagerProfile(session, profile) {
  return {
    name: session.user.name || profile?.name || "Manager",
    email: session.user.email || profile?.contactEmail || profile?.email || "",
    image: session.user.image || profile?.image || profile?.logo || null,
    role: "manager",
    businessName: profile?.businessName || profile?.companyName || "Caterza Manager Portal",
  };
}

function userLookupIds(bookings) {
  const ids = bookings.flatMap((booking) => {
    const value = toPlainId(booking.customerId);
    return ObjectId.isValid(value) ? [value, new ObjectId(value)] : [value];
  });

  return [...new Map(ids.map((id) => [id.toString(), id])).values()];
}

async function getCustomerMap(bookings) {
  const ids = userLookupIds(bookings);
  if (!ids.length) return new Map();

  const documents = await getDB().collection("user").find(
    { $or: [{ id: { $in: ids } }, { _id: { $in: ids } }] },
    { projection: { id: 1, name: 1, email: 1, image: 1 } },
  ).toArray();

  return new Map(documents.flatMap((document) => {
    const values = [document.id, document._id].filter(Boolean).map(toPlainId);
    return values.map((value) => [value, document]);
  }));
}

router.get("/dashboard", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });

    const bookingsCollection = getCollection("bookings");
    const paymentsCollection = getCollection("payments");
    const packagesCollection = getCollection("packages");
    const [managerProfile, totalPackages, bookingDocuments] = await Promise.all([
      getCollection("managerProfiles").findOne(
        getManagerProfileQuery(session.user.id),
        { projection: { name: 1, businessName: 1, companyName: 1, image: 1, logo: 1, contactEmail: 1, email: 1 } },
      ),
      packagesCollection.countDocuments({ ...managerFilter(session.user.id), isActive: { $ne: false } }),
      bookingsCollection.find(
        managerFilter(session.user.id),
        {
          projection: {
            customerId: 1,
            customerName: 1,
            customerEmail: 1,
            customer: 1,
            bookingNumber: 1,
            packageName: 1,
            packageImage: 1,
            packageSnapshot: 1,
            eventDate: 1,
            eventLocation: 1,
            venue: 1,
            location: 1,
            guestCount: 1,
            numberOfGuests: 1,
            totalAmount: 1,
            bookingStatus: 1,
            paymentStatus: 1,
            createdAt: 1,
          },
        },
      ).sort({ createdAt: -1, _id: -1 }).toArray(),
    ]);

    const customerMap = await getCustomerMap(bookingDocuments);
    const paymentBookingIds = getPaymentBookingIds(bookingDocuments);
    const paymentDocuments = paymentBookingIds.length
      ? await paymentsCollection.find(
        { bookingId: { $in: paymentBookingIds } },
        { projection: { bookingId: 1, status: 1 } },
      ).toArray()
      : [];
    const paymentStatusByBooking = buildPaymentStatusMap(paymentDocuments);
    const serializedBookings = bookingDocuments.map((booking) => serializeBooking(booking, paymentStatusByBooking, customerMap));

    const paidBookings = serializedBookings.filter((booking) => booking.paymentStatus === "paid");
    const awaitingPaymentBookings = serializedBookings.filter(
      (booking) => booking.bookingStatus === "completed" && !["paid", "refunded"].includes(booking.paymentStatus),
    );
    const paidBookingIds = new Set(paidBookings.map((booking) => booking._id));
    const verifiedPaymentCount = paymentDocuments.filter((payment) => payment.status === "paid")
      .filter((payment) => paidBookingIds.has(toPlainId(payment.bookingId))).length || paidBookings.length;
    const totalRevenueReceived = paidBookings.reduce((total, booking) => total + booking.totalAmount, 0);
    const pendingCustomerPayments = awaitingPaymentBookings.reduce((total, booking) => total + booking.totalAmount, 0);
    const now = Date.now();
    const upcomingEvents = serializedBookings
      .filter((booking) => {
        const eventTimestamp = new Date(booking.eventDate || "").getTime();
        return UPCOMING_STATUSES.has(booking.bookingStatus) && Number.isFinite(eventTimestamp) && eventTimestamp >= now;
      })
      .sort((a, b) => new Date(a.eventDate || 0).getTime() - new Date(b.eventDate || 0).getTime())
      .slice(0, 5);

    return res.status(200).json({
      data: {
        user: serializeManagerProfile(session, managerProfile),
        stats: {
          totalPackages,
          totalBookingRequests: serializedBookings.length,
          confirmedBookings: serializedBookings.filter((booking) => booking.bookingStatus === "confirmed").length,
          completedEvents: serializedBookings.filter((booking) => booking.bookingStatus === "completed").length,
          totalRevenueReceived,
          completedAwaitingPayment: awaitingPaymentBookings.length,
        },
        revenue: {
          totalRevenueReceived,
          successfulTransactions: verifiedPaymentCount,
          pendingCustomerPayments,
          pendingCustomerPaymentCount: awaitingPaymentBookings.length,
        },
        recentBookingRequests: serializedBookings.slice(0, 5),
        upcomingEvents,
      },
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
