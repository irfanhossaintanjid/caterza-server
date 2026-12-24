import express from "express";
import { ObjectId } from "mongodb";
import { getAuth } from "../config/auth.js";
import { getCollection } from "../config/collections.js";

const router = express.Router();

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function toAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

function getPaymentStatus(booking, paymentStatusByBooking) {
  return paymentStatusByBooking.get(toPlainId(booking._id)) || booking.paymentStatus || "unpaid";
}

function serializeBooking(booking, paymentStatusByBooking) {
  const packageSnapshot = booking.packageSnapshot || {};

  return {
    _id: toPlainId(booking._id),
    bookingNumber: booking.bookingNumber || toPlainId(booking._id),
    packageName: packageSnapshot.name || booking.packageName || "Catering package",
    eventDate: booking.eventDate || null,
    guestCount: booking.guestCount ?? booking.numberOfGuests ?? null,
    totalAmount: toAmount(booking.totalAmount),
    bookingStatus: booking.bookingStatus || "pending",
    paymentStatus: getPaymentStatus(booking, paymentStatusByBooking),
  };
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

export default router;
