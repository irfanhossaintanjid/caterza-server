import express from "express";
import { ObjectId } from "mongodb";
import { getAuth } from "../config/auth.js";
import { getCollection } from "../config/collections.js";

const router = express.Router();

function createPaymentError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function getCustomerSession(req) {
  const session = await getAuth().api.getSession({ headers: req.headers });

  if (!session?.user) {
    throw createPaymentError(401, "You must be signed in to make a payment.");
  }

  if ((session.user.role || "customer") !== "customer") {
    throw createPaymentError(403, "Only customer accounts can make payments.");
  }

  return session;
}

function bookingIdentifiers(value) {
  const plainId = value?.toString?.() ?? value;
  if (!ObjectId.isValid(plainId)) return [plainId];
  return [plainId, new ObjectId(plainId)];
}

router.post("/payments/initialize", async (req, res, next) => {
  try {
    const session = await getCustomerSession(req);
    const bookingId = typeof req.body?.bookingId === "string" ? req.body.bookingId.trim() : "";

    if (!ObjectId.isValid(bookingId)) {
      return res.status(400).json({ message: "Invalid booking ID." });
    }

    const booking = await getCollection("bookings").findOne({
      _id: new ObjectId(bookingId),
      customerId: session.user.id,
    }, { projection: { bookingNumber: 1, bookingStatus: 1, paymentStatus: 1, totalAmount: 1 } });

    if (!booking) {
      return res.status(404).json({ message: "Booking not found." });
    }

    const paymentIds = bookingIdentifiers(booking._id);
    const successfulPayment = await getCollection("payments").findOne({
      bookingId: { $in: paymentIds },
      status: "paid",
    }, { projection: { transactionId: 1 } });

    if (booking.bookingStatus !== "completed") {
      return res.status(409).json({ message: "Payment is available only after the booking is completed." });
    }

    if (booking.paymentStatus === "paid" || successfulPayment) {
      return res.status(409).json({ message: "This booking has already been paid." });
    }

    return res.status(503).json({
      code: "PAYMENT_GATEWAY_NOT_CONFIGURED",
      message: "Payment gateway configuration is required before online payment can be completed.",
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
