import express from "express";
import { ObjectId } from "mongodb";
import { getAuth } from "../config/auth.js";
import { getCollection } from "../config/collections.js";

const router = express.Router();
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 50;
const BOOKING_STATUSES = new Set(["pending", "confirmed", "rejected", "cancelled", "preparation", "in_progress", "completed"]);
const PAYMENT_STATUSES = new Set(["unpaid", "pending", "paid", "failed", "refunded"]);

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

function toPositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function getPaymentStatus(booking, paymentStatusByBooking) {
  return paymentStatusByBooking.get(toPlainId(booking._id)) || booking.paymentStatus || "unpaid";
}

function serializeBooking(booking, paymentStatusByBooking) {
  const packageSnapshot = booking.packageSnapshot || {};

  return {
    _id: toPlainId(booking._id),
    bookingNumber: booking.bookingNumber || toPlainId(booking._id),
    packageId: toPlainId(booking.packageId || packageSnapshot.packageId || packageSnapshot._id || null),
    packageName: packageSnapshot.name || booking.packageName || "Catering package",
    packageImage: packageSnapshot.image || booking.packageImage || null,
    eventDate: booking.eventDate || null,
    guestCount: booking.guestCount ?? booking.numberOfGuests ?? null,
    totalAmount: toAmount(booking.totalAmount),
    bookingStatus: booking.bookingStatus || "pending",
    paymentStatus: getPaymentStatus(booking, paymentStatusByBooking),
    createdAt: booking.createdAt || null,
  };
}

function bookingProjection() {
  return {
    bookingNumber: 1,
    packageId: 1,
    packageName: 1,
    packageImage: 1,
    packageSnapshot: 1,
    eventDate: 1,
    guestCount: 1,
    numberOfGuests: 1,
    totalAmount: 1,
    bookingStatus: 1,
    paymentStatus: 1,
    createdAt: 1,
  };
}

async function getPaymentStatusMap(paymentsCollection, bookingDocuments) {
  const bookingIds = bookingDocuments.map((booking) => toPlainId(booking._id));
  const bookingObjectIds = bookingIds.filter((bookingId) => ObjectId.isValid(bookingId)).map((bookingId) => new ObjectId(bookingId));
  const paymentBookingIds = [...bookingIds, ...bookingObjectIds];
  const paymentDocuments = paymentBookingIds.length
    ? await paymentsCollection.find({ bookingId: { $in: paymentBookingIds } }, { projection: { bookingId: 1, status: 1 } }).toArray()
    : [];
  const paymentStatusByBooking = new Map();

  for (const payment of paymentDocuments) {
    const bookingId = toPlainId(payment.bookingId);
    const currentStatus = paymentStatusByBooking.get(bookingId);
    if (!currentStatus || payment.status === "paid" || (payment.status === "pending" && currentStatus === "unpaid")) {
      paymentStatusByBooking.set(bookingId, payment.status);
    }
  }

  return paymentStatusByBooking;
}

function buildStats(serializedBookings) {
  return serializedBookings.reduce(
    (summary, booking) => {
      summary.totalBookings += 1;
      if (booking.bookingStatus === "pending") summary.pendingRequests += 1;
      if (booking.bookingStatus === "confirmed") summary.confirmedBookings += 1;
      if (booking.bookingStatus === "completed") summary.completedEvents += 1;
      if (booking.bookingStatus === "cancelled") summary.cancelledBookings += 1;
      if (booking.paymentStatus === "paid") summary.totalAmountPaid += booking.totalAmount;
      return summary;
    },
    {
      totalBookings: 0,
      pendingRequests: 0,
      confirmedBookings: 0,
      completedEvents: 0,
      cancelledBookings: 0,
      totalAmountPaid: 0,
    },
  );
}

async function getCustomerSession(req) {
  const session = await getAuth().api.getSession({ headers: req.headers });

  if (!session?.user) {
    const error = new Error("You must be signed in to view your bookings.");
    error.statusCode = 401;
    throw error;
  }

  const role = session.user.role || "customer";
  if (role !== "customer") {
    const error = new Error("This booking page is available for customer accounts only.");
    error.statusCode = 403;
    throw error;
  }

  return { session, role };
}

function serializeUser(session, role) {
  return {
    name: session.user.name || "Caterza customer",
    email: session.user.email,
    image: session.user.image || null,
    role,
  };
}

function serializeManager(managerProfile, booking) {
  const embeddedManager = booking.manager || {};
  const profile = managerProfile || {};
  const businessName = profile.businessName || profile.companyName || embeddedManager.businessName || embeddedManager.companyName || "Catering business";

  return {
    name: profile.name || embeddedManager.name || businessName,
    businessName,
    image: profile.image || profile.logo || embeddedManager.image || embeddedManager.logo || null,
    contactPhone: profile.contactPhone || profile.phone || embeddedManager.contactPhone || embeddedManager.phone || null,
    contactEmail: profile.contactEmail || profile.email || embeddedManager.contactEmail || embeddedManager.email || null,
  };
}

async function findManagerProfile(booking) {
  const managerId = booking.managerId;
  if (!managerId) return null;

  const plainManagerId = toPlainId(managerId);
  const managerIdentifiers = [plainManagerId];
  if (ObjectId.isValid(plainManagerId)) managerIdentifiers.push(new ObjectId(plainManagerId));

  return getCollection("managerProfiles").findOne(
    { $or: [{ userId: { $in: managerIdentifiers } }, { _id: { $in: managerIdentifiers } }] },
    { projection: { name: 1, businessName: 1, companyName: 1, image: 1, logo: 1, contactPhone: 1, phone: 1, contactEmail: 1, email: 1 } },
  );
}

router.get("/dashboard", async (req, res, next) => {
  try {
    const session = await getAuth().api.getSession({ headers: req.headers });

    if (!session?.user) {
      return res.status(401).json({ message: "You must be signed in to view the customer dashboard." });
    }

    const role = session.user.role || "customer";
    if (role !== "customer") {
      return res.status(403).json({ message: "This dashboard is available for customer accounts only." });
    }

    const bookingsCollection = getCollection("bookings");
    const paymentsCollection = getCollection("payments");
    const bookingDocuments = await bookingsCollection
      .find(
        { customerId: session.user.id },
        {
          projection: {
            bookingNumber: 1,
            packageName: 1,
            packageSnapshot: 1,
            eventDate: 1,
            guestCount: 1,
            numberOfGuests: 1,
            totalAmount: 1,
            bookingStatus: 1,
            paymentStatus: 1,
            createdAt: 1,
          },
        },
      )
      .sort({ createdAt: -1, _id: -1 })
      .toArray();

    const bookingIds = bookingDocuments.map((booking) => toPlainId(booking._id));
    const bookingObjectIds = bookingIds.filter((bookingId) => ObjectId.isValid(bookingId)).map((bookingId) => new ObjectId(bookingId));
    const paymentBookingIds = [...bookingIds, ...bookingObjectIds];
    const paymentDocuments = paymentBookingIds.length
      ? await paymentsCollection.find({ bookingId: { $in: paymentBookingIds } }, { projection: { bookingId: 1, status: 1 } }).toArray()
      : [];
    const paymentStatusByBooking = new Map(
      paymentDocuments.map((payment) => [toPlainId(payment.bookingId), payment.status]),
    );

    const serializedBookings = bookingDocuments.map((booking) => serializeBooking(booking, paymentStatusByBooking));
    const stats = serializedBookings.reduce(
      (summary, booking) => {
        summary.totalBookings += 1;
        if (booking.bookingStatus === "pending") summary.pendingRequests += 1;
        if (booking.bookingStatus === "confirmed") summary.confirmedBookings += 1;
        if (booking.bookingStatus === "completed") summary.completedEvents += 1;
        if (booking.paymentStatus === "paid") summary.totalAmountPaid += booking.totalAmount;
        return summary;
      },
      {
        totalBookings: 0,
        pendingRequests: 0,
        confirmedBookings: 0,
        completedEvents: 0,
        totalAmountPaid: 0,
      },
    );

    return res.status(200).json({
      data: {
        user: {
          name: session.user.name || "Caterza customer",
          email: session.user.email,
          image: session.user.image || null,
          role,
        },
        stats,
        recentBookings: serializedBookings.slice(0, 5),
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/bookings", async (req, res, next) => {
  try {
    const { session, role } = await getCustomerSession(req);
    const bookingsCollection = getCollection("bookings");
    const paymentsCollection = getCollection("payments");
    const requestedPage = toPositiveInteger(req.query.page, 1);
    const limit = Math.min(toPositiveInteger(req.query.limit, DEFAULT_LIMIT), MAX_LIMIT);
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const bookingStatus = typeof req.query.bookingStatus === "string" ? req.query.bookingStatus.trim() : "";
    const paymentStatus = typeof req.query.paymentStatus === "string" ? req.query.paymentStatus.trim() : "";
    const eventDate = typeof req.query.eventDate === "string" ? req.query.eventDate.trim() : "";
    const filter = { customerId: session.user.id };
    const conditions = [];

    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      conditions.push({
        $or: [
          { bookingNumber: expression },
          { packageName: expression },
          { "packageSnapshot.name": expression },
        ],
      });
    }

    if (bookingStatus) {
      if (!BOOKING_STATUSES.has(bookingStatus)) {
        return res.status(400).json({ message: "Invalid booking status filter." });
      }
      filter.bookingStatus = bookingStatus;
    }

    if (paymentStatus) {
      if (!PAYMENT_STATUSES.has(paymentStatus)) {
        return res.status(400).json({ message: "Invalid payment status filter." });
      }

      const paymentDocuments = await paymentsCollection.find(
        { status: paymentStatus },
        { projection: { bookingId: 1 } },
      ).toArray();
      const paymentIds = paymentDocuments.flatMap((payment) => {
        const plainId = toPlainId(payment.bookingId);
        return ObjectId.isValid(plainId) ? [plainId, new ObjectId(plainId)] : [plainId];
      });
      conditions.push({ _id: { $in: paymentIds } });
    }

    if (eventDate) {
      const parsedDate = new Date(`${eventDate}T00:00:00.000Z`);
      if (Number.isNaN(parsedDate.getTime())) {
        return res.status(400).json({ message: "Invalid event date filter." });
      }
      const nextDate = new Date(parsedDate);
      nextDate.setUTCDate(nextDate.getUTCDate() + 1);
      conditions.push({
        $or: [
          { eventDate: { $gte: parsedDate, $lt: nextDate } },
          { eventDate: new RegExp(`^${escapeRegex(eventDate)}`) },
        ],
      });
    }

    if (conditions.length) filter.$and = conditions;

    const totalBookings = await bookingsCollection.countDocuments(filter);
    const totalPages = totalBookings ? Math.ceil(totalBookings / limit) : 0;
    const currentPage = totalPages ? Math.min(requestedPage, totalPages) : 1;
    const [bookingDocuments, allBookingDocuments] = await Promise.all([
      bookingsCollection
        .find(filter, { projection: bookingProjection() })
        .sort({ createdAt: -1, _id: -1 })
        .skip((currentPage - 1) * limit)
        .limit(limit)
        .toArray(),
      bookingsCollection
        .find({ customerId: session.user.id }, { projection: bookingProjection() })
        .sort({ createdAt: -1, _id: -1 })
        .toArray(),
    ]);

    const paymentStatusByBooking = await getPaymentStatusMap(paymentsCollection, allBookingDocuments);
    const serializedBookings = bookingDocuments.map((booking) => serializeBooking(booking, paymentStatusByBooking));
    const allSerializedBookings = allBookingDocuments.map((booking) => serializeBooking(booking, paymentStatusByBooking));

    return res.status(200).json({
      data: serializedBookings,
      user: serializeUser(session, role),
      stats: buildStats(allSerializedBookings),
      totalBookings,
      currentPage,
      totalPages,
      limit,
      pagination: { totalBookings, currentPage, totalPages, limit },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/bookings/:id", async (req, res, next) => {
  try {
    const { session, role } = await getCustomerSession(req);
    const bookingId = ObjectId.isValid(req.params.id) ? new ObjectId(req.params.id) : null;

    if (!bookingId) {
      return res.status(400).json({ message: "Invalid booking ID." });
    }

    const booking = await getCollection("bookings").findOne(
      { _id: bookingId, customerId: session.user.id },
      {
        projection: {
          ...bookingProjection(),
          managerId: 1,
          manager: 1,
          eventType: 1,
          occasion: 1,
          eventCategory: 1,
          eventLocation: 1,
          venue: 1,
          location: 1,
          specialRequirements: 1,
          notes: 1,
          pricePerPerson: 1,
          updatedAt: 1,
        },
      },
    );

    if (!booking) {
      return res.status(404).json({ message: "Booking not found." });
    }

    const paymentStatusByBooking = await getPaymentStatusMap(getCollection("payments"), [booking]);
    const serializedBooking = serializeBooking(booking, paymentStatusByBooking);
    const packageSnapshot = booking.packageSnapshot || {};
    const managerProfile = await findManagerProfile(booking);
    const menuItems = Array.isArray(packageSnapshot.menuItems)
      ? packageSnapshot.menuItems.map((item) => ({
          _id: toPlainId(item._id),
          name: item.name || "Menu item",
          description: item.description || "",
          category: item.category || "",
        }))
      : [];

    return res.status(200).json({
      data: {
        ...serializedBooking,
        category: packageSnapshot.category || "Uncategorized",
        description: packageSnapshot.description || booking.packageDescription || "",
        pricePerPerson: toAmount(booking.pricePerPerson ?? packageSnapshot.pricePerPerson),
        menuItems,
        eventType: booking.eventType || booking.eventCategory || booking.occasion || "Not specified",
        eventLocation: booking.eventLocation || booking.venue || booking.location || "Not specified",
        specialRequirements: booking.specialRequirements || booking.notes || "No special requirements added.",
        createdAt: booking.createdAt || null,
        updatedAt: booking.updatedAt || null,
        manager: serializeManager(managerProfile, booking),
      },
      user: serializeUser(session, role),
    });
  } catch (error) {
    return next(error);
  }
});

router.patch("/bookings/:id/cancel", async (req, res, next) => {
  try {
    const { session } = await getCustomerSession(req);
    const bookingId = ObjectId.isValid(req.params.id) ? new ObjectId(req.params.id) : null;

    if (!bookingId) {
      return res.status(400).json({ message: "Invalid booking ID." });
    }

    const result = await getCollection("bookings").updateOne(
      { _id: bookingId, customerId: session.user.id, bookingStatus: "pending" },
      { $set: { bookingStatus: "cancelled", updatedAt: new Date() } },
    );

    if (!result.matchedCount) {
      return res.status(409).json({ message: "Only pending bookings can be cancelled." });
    }

    return res.status(200).json({ success: true, message: "Booking cancelled successfully." });
  } catch (error) {
    return next(error);
  }
});

export default router;
