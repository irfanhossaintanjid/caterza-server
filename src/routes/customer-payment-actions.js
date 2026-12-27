import express from "express";
import { ObjectId } from "mongodb";
import { env } from "../config/env.js";
import { getCollection } from "../config/collections.js";
import { getTrustedSession } from "../middleware/auth.js";
import {
  bookingIdentifiers,
  computeExpectedBookingAmount,
  createCheckoutSession,
  createStripeError,
  finalizePaidStripeSession,
  generateTransactionId,
  getStripeCurrency,
  isStripeConfigured,
  markStripePaymentFailed,
  retrieveCheckoutSession,
  validateStripeSessionAgainstBooking,
} from "../lib/stripe.js";

const router = express.Router();

async function getCustomerSession(req) {
  const session = getTrustedSession(req);

  if (!session?.user) {
    throw createStripeError(401, "You must be signed in to make a payment.");
  }

  if ((session.user.role || "customer") !== "customer") {
    throw createStripeError(403, "Only customer accounts can make payments.");
  }

  return session;
}

router.post("/payments/initialize", async (req, res, next) => {
  try {
    const session = await getCustomerSession(req);
    const bookingId = typeof req.body?.bookingId === "string" ? req.body.bookingId.trim() : "";

    if (!ObjectId.isValid(bookingId)) {
      return res.status(400).json({ message: "Invalid booking ID." });
    }

    const bookingsCollection = getCollection("bookings");
    const paymentsCollection = getCollection("payments");
    const booking = await bookingsCollection.findOne(
      {
        _id: new ObjectId(bookingId),
        customerId: session.user.id,
      },
      {
        projection: {
          bookingNumber: 1,
          customerId: 1,
          managerId: 1,
          bookingStatus: 1,
          paymentStatus: 1,
          pricePerPerson: 1,
          guestCount: 1,
          totalAmount: 1,
          packageSnapshot: 1,
          packageName: 1,
        },
      },
    );

    if (!booking) {
      return res.status(404).json({ message: "Booking not found." });
    }

    if (booking.bookingStatus !== "completed") {
      return res.status(409).json({ message: "Payment is available only after the booking is completed." });
    }

    const paymentIds = bookingIdentifiers(booking._id);
    const settledPayment = await paymentsCollection.findOne(
      {
        bookingId: { $in: paymentIds },
        status: { $in: ["paid", "refunded"] },
      },
      { projection: { transactionId: 1, status: 1 } },
    );

    if (booking.paymentStatus === "paid" || settledPayment) {
      return res.status(409).json({
        code: "ALREADY_PAID",
        message: "This booking has already been paid.",
      });
    }

    if (!isStripeConfigured()) {
      return res.status(503).json({
        code: "PAYMENT_GATEWAY_NOT_CONFIGURED",
        message: "Payment gateway configuration is required before online payment can be completed.",
      });
    }

    const expectedAmount = computeExpectedBookingAmount(booking);
    const expectedAmountMinor = Math.round(expectedAmount * 100);
    const currency = getStripeCurrency();

    // Reuse an active pending checkout session when valid, or finalize if it was already paid.
    const existingPending = await paymentsCollection.findOne(
      {
        bookingId: { $in: paymentIds },
        status: "pending",
        gateway: "stripe",
        stripeSessionId: { $type: "string" },
      },
      { sort: { createdAt: -1 } },
    );

    if (existingPending?.stripeSessionId) {
      try {
        const previousSession = await retrieveCheckoutSession(existingPending.stripeSessionId);

        if (previousSession.payment_status === "paid") {
          await finalizePaidStripeSession({
            stripeSession: previousSession,
            booking,
            paymentDocument: existingPending,
          });
          return res.status(409).json({
            code: "ALREADY_PAID",
            message: "This booking has already been paid.",
          });
        }

        if (
          previousSession.status === "open"
          && typeof previousSession.url === "string"
          && Number(previousSession.amount_total) === expectedAmountMinor
          && previousSession.currency?.toLowerCase() === currency
        ) {
          return res.status(200).json({
            success: true,
            reused: true,
            message: "Continuing your existing secure payment session.",
            data: {
              checkoutUrl: previousSession.url,
              sessionId: previousSession.id,
              transactionId: existingPending.transactionId,
              amount: expectedAmount,
              currency,
            },
          });
        }

        await markStripePaymentFailed(
          existingPending.stripeSessionId,
          previousSession.status === "expired" ? "expired" : "replaced",
        );
      } catch {
        await markStripePaymentFailed(existingPending.stripeSessionId, "replaced");
      }
    }

    const transactionId = generateTransactionId();
    const plainBookingId = booking._id.toString();
    const packageName = booking.packageSnapshot?.name || booking.packageName || "Caterza Catering Package";
    const bookingNumber = booking.bookingNumber || plainBookingId;
    const guestLabel = Number.isInteger(Number(booking.guestCount)) && Number(booking.guestCount) > 0
      ? `${booking.guestCount} guests`
      : "full package";
    const encodedBookingId = encodeURIComponent(plainBookingId);
    const successUrl = `${env.clientUrl}/dashboard/customer/payments/result?status=success&bookingId=${encodedBookingId}&session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl = `${env.clientUrl}/dashboard/customer/payments/result?status=cancelled&bookingId=${encodedBookingId}&session_id={CHECKOUT_SESSION_ID}`;

    const stripeSession = await createCheckoutSession({
      amountMinor: expectedAmountMinor,
      currency,
      productName: packageName,
      description: `Booking #${bookingNumber} (${guestLabel}) — full settlement`,
      customerEmail: session.user.email || undefined,
      bookingId: plainBookingId,
      bookingNumber,
      customerId: session.user.id,
      transactionId,
      successUrl,
      cancelUrl,
    });

    if (!stripeSession?.id || typeof stripeSession?.url !== "string") {
      throw createStripeError(502, "Payment checkout URL could not be created. Please try again.");
    }

    const now = new Date();
    await paymentsCollection.insertOne({
      transactionId,
      bookingId: booking._id,
      bookingNumber,
      customerId: session.user.id,
      managerId: booking.managerId || null,
      amount: expectedAmount,
      currency,
      status: "pending",
      paymentMethod: "Stripe",
      gateway: "stripe",
      stripeSessionId: stripeSession.id,
      stripePaymentIntentId: typeof stripeSession.payment_intent === "string" ? stripeSession.payment_intent : null,
      paidAt: null,
      paymentDate: null,
      createdAt: now,
      updatedAt: now,
    });

    return res.status(201).json({
      success: true,
      message: "Secure Stripe checkout session created.",
      data: {
        checkoutUrl: stripeSession.url,
        sessionId: stripeSession.id,
        transactionId,
        amount: expectedAmount,
        currency,
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/payments/verify", async (req, res, next) => {
  try {
    const session = await getCustomerSession(req);
    const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
    const requestedBookingId = typeof req.body?.bookingId === "string" ? req.body.bookingId.trim() : "";
    const cancelled = req.body?.cancelled === true;

    if (!sessionId || !/^cs_[a-zA-Z0-9_]{8,200}$/.test(sessionId)) {
      return res.status(400).json({ message: "A valid Stripe session ID is required." });
    }

    if (requestedBookingId && !ObjectId.isValid(requestedBookingId)) {
      return res.status(400).json({ message: "Invalid booking ID." });
    }

    if (!isStripeConfigured()) {
      return res.status(503).json({
        code: "PAYMENT_GATEWAY_NOT_CONFIGURED",
        message: "Payment gateway configuration is required before payment can be verified.",
      });
    }

    const paymentsCollection = getCollection("payments");
    const bookingsCollection = getCollection("bookings");
    const paymentDocument = await paymentsCollection.findOne({ stripeSessionId: sessionId });
    const stripeSession = await retrieveCheckoutSession(sessionId);

    const metadataBookingId = requestedBookingId
      || paymentDocument?.bookingId?.toString?.()
      || stripeSession?.metadata?.bookingId
      || stripeSession?.client_reference_id
      || "";

    if (!ObjectId.isValid(metadataBookingId)) {
      return res.status(404).json({ message: "Associated booking could not be found." });
    }

    const booking = await bookingsCollection.findOne({
      _id: new ObjectId(metadataBookingId),
      customerId: session.user.id,
    });

    if (!booking) {
      return res.status(404).json({ message: "Booking not found." });
    }

    if (paymentDocument && paymentDocument.bookingId.toString() !== booking._id.toString()) {
      return res.status(403).json({ message: "Payment session does not match this booking." });
    }

    if (booking.bookingStatus !== "completed" && booking.paymentStatus !== "paid") {
      return res.status(409).json({ message: "Payment is available only after the booking is completed." });
    }

    validateStripeSessionAgainstBooking(stripeSession, booking, paymentDocument?.currency || getStripeCurrency());

    if (stripeSession.payment_status === "paid") {
      const finalizedPayment = await finalizePaidStripeSession({
        stripeSession,
        booking,
        paymentDocument,
      });

      return res.status(200).json({
        success: true,
        verified: true,
        status: "paid",
        message: "Payment verified successfully.",
        data: {
          transactionId: finalizedPayment?.transactionId || paymentDocument?.transactionId || null,
          bookingId: booking._id.toString(),
          bookingNumber: booking.bookingNumber || booking._id.toString(),
          amount: finalizedPayment?.amount ?? computeExpectedBookingAmount(booking),
          currency: finalizedPayment?.currency || getStripeCurrency(),
          status: finalizedPayment?.status || "paid",
          paidAt: finalizedPayment?.paidAt || new Date().toISOString(),
        },
      });
    }

    if (cancelled || stripeSession.status === "expired") {
      await markStripePaymentFailed(sessionId, cancelled ? "cancelled" : "expired");
      return res.status(200).json({
        success: true,
        verified: false,
        status: "failed",
        message: cancelled
          ? "Payment was cancelled before completion. Your booking remains awaiting payment."
          : "This payment session expired before completion. Please try again.",
        data: {
          transactionId: paymentDocument?.transactionId || null,
          bookingId: booking._id.toString(),
          bookingNumber: booking.bookingNumber || booking._id.toString(),
          amount: computeExpectedBookingAmount(booking),
          currency: paymentDocument?.currency || getStripeCurrency(),
          status: "failed",
          paidAt: null,
        },
      });
    }

    return res.status(200).json({
      success: true,
      verified: false,
      status: "pending",
      message: "Payment is still awaiting confirmation from Stripe.",
      data: {
        transactionId: paymentDocument?.transactionId || null,
        bookingId: booking._id.toString(),
        bookingNumber: booking.bookingNumber || booking._id.toString(),
        amount: computeExpectedBookingAmount(booking),
        currency: paymentDocument?.currency || getStripeCurrency(),
        status: "pending",
        paidAt: null,
      },
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
