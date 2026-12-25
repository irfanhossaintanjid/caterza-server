import express from "express";
import { ObjectId } from "mongodb";
import { getAuth } from "../config/auth.js";
import { getCollection } from "../config/collections.js";

const router = express.Router();

function createReviewError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function bookingIdentifiers(value) {
  const plainId = toPlainId(value);
  if (!ObjectId.isValid(plainId)) return [plainId];
  return [plainId, new ObjectId(plainId)];
}

async function getCustomerSession(req) {
  const session = await getAuth().api.getSession({ headers: req.headers });

  if (!session?.user) {
    throw createReviewError(401, "You must be signed in to view your reviews.");
  }

  if ((session.user.role || "customer") !== "customer") {
    throw createReviewError(403, "Only customer accounts can manage reviews.");
  }

  return session;
}

function serializeReview(review) {
  return {
    _id: toPlainId(review._id),
    bookingId: toPlainId(review.bookingId),
    packageId: toPlainId(review.packageId),
    packageName: review.packageName || "Catering package",
    rating: review.rating,
    comment: review.comment,
    createdAt: review.createdAt || null,
  };
}

function serializeEligibleBooking(booking) {
  const snapshot = booking.packageSnapshot || {};
  return {
    _id: toPlainId(booking._id),
    bookingNumber: booking.bookingNumber || toPlainId(booking._id),
    packageId: toPlainId(booking.packageId || snapshot.packageId || null),
    packageName: snapshot.name || booking.packageName || "Catering package",
    packageImage: snapshot.image || booking.packageImage || null,
    eventDate: booking.eventDate || null,
  };
}

async function getPaidBookingIds(bookingDocuments) {
  const bookingIds = bookingDocuments.flatMap((booking) => bookingIdentifiers(booking._id));
  if (!bookingIds.length) return new Set();

  const payments = await getCollection("payments").find({
    bookingId: { $in: bookingIds },
    status: "paid",
  }, { projection: { bookingId: 1 } }).toArray();

  return new Set(payments.map((payment) => toPlainId(payment.bookingId)));
}

router.get("/reviews", async (req, res, next) => {
  try {
    const session = await getCustomerSession(req);
    const bookings = await getCollection("bookings").find({
      customerId: session.user.id,
      bookingStatus: "completed",
    }, {
      projection: {
        bookingNumber: 1,
        packageId: 1,
        packageName: 1,
        packageImage: 1,
        packageSnapshot: 1,
        eventDate: 1,
        paymentStatus: 1,
      },
    }).sort({ createdAt: -1, _id: -1 }).toArray();
    const paidBookingIds = await getPaidBookingIds(bookings);
    const reviews = await getCollection("reviews").find({ customerId: session.user.id }).sort({ createdAt: -1, _id: -1 }).toArray();
    const reviewedBookingIds = new Set(reviews.map((review) => toPlainId(review.bookingId)));
    const eligibleBookings = bookings
      .filter((booking) => booking.paymentStatus === "paid" || paidBookingIds.has(toPlainId(booking._id)))
      .filter((booking) => !reviewedBookingIds.has(toPlainId(booking._id)))
      .map(serializeEligibleBooking);

    return res.status(200).json({
      data: {
        eligibleBookings,
        reviews: reviews.map(serializeReview),
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/reviews", async (req, res, next) => {
  try {
    const session = await getCustomerSession(req);
    const bookingId = typeof req.body?.bookingId === "string" ? req.body.bookingId.trim() : "";
    const rating = Number(req.body?.rating);
    const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";

    if (!ObjectId.isValid(bookingId)) {
      throw createReviewError(400, "Invalid booking ID.");
    }
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw createReviewError(400, "Rating must be a whole number from 1 to 5.");
    }
    if (comment.length < 5 || comment.length > 2000) {
      throw createReviewError(400, "Review comment must be between 5 and 2,000 characters.");
    }

    const booking = await getCollection("bookings").findOne({
      _id: new ObjectId(bookingId),
      customerId: session.user.id,
      bookingStatus: "completed",
    }, { projection: { packageId: 1, packageName: 1, packageSnapshot: 1, managerId: 1, paymentStatus: 1 } });

    if (!booking) {
      throw createReviewError(409, "Only completed bookings belonging to you can be reviewed.");
    }

    const paidPayment = await getCollection("payments").findOne({
      bookingId: { $in: bookingIdentifiers(booking._id) },
      status: "paid",
    }, { projection: { _id: 1 } });
    if (booking.paymentStatus !== "paid" && !paidPayment) {
      throw createReviewError(409, "A booking must be paid before it can be reviewed.");
    }

    const snapshot = booking.packageSnapshot || {};
    const review = {
      bookingId: booking._id,
      packageId: booking.packageId || snapshot.packageId || null,
      packageName: snapshot.name || booking.packageName || "Catering package",
      customerId: session.user.id,
      managerId: booking.managerId || null,
      rating,
      comment,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    try {
      const result = await getCollection("reviews").insertOne(review);
      review._id = result.insertedId;
    } catch (error) {
      if (error?.code === 11000) {
        throw createReviewError(409, "This booking has already been reviewed.");
      }
      throw error;
    }

    return res.status(201).json({ message: "Review submitted successfully.", data: serializeReview(review) });
  } catch (error) {
    return next(error);
  }
});

export default router;
