import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import {
  finalizePaidStripeSession,
  getStripeWebhookSecret,
  markStripePaymentFailed,
  markStripePaymentRefunded,
  verifyStripeWebhookSignature,
} from "../lib/stripe.js";

const router = express.Router();

router.post("/stripe", express.raw({ type: "application/json" }), async (req, res, next) => {
  try {
    const webhookSecret = getStripeWebhookSecret();
    if (!webhookSecret) {
      return res.status(503).json({
        code: "WEBHOOK_NOT_CONFIGURED",
        message: "Stripe webhook secret is not configured.",
      });
    }

    const signature = req.get("stripe-signature");
    if (!verifyStripeWebhookSignature(req.body, signature, webhookSecret)) {
      return res.status(400).json({ message: "Invalid Stripe webhook signature." });
    }

    let event;
    try {
      event = JSON.parse(req.body.toString("utf8"));
    } catch {
      return res.status(400).json({ message: "Invalid Stripe webhook payload." });
    }

    const eventType = event?.type;
    const object = event?.data?.object;

    if (eventType === "checkout.session.completed" || eventType === "checkout.session.async_payment_succeeded") {
      if (object?.payment_status === "paid" && object?.id) {
        const paymentDocument = await getCollection("payments").findOne({ stripeSessionId: object.id });
        const bookingId = paymentDocument?.bookingId?.toString?.() || object.metadata?.bookingId || object.client_reference_id || "";

        if (ObjectId.isValid(bookingId)) {
          const booking = await getCollection("bookings").findOne({ _id: new ObjectId(bookingId) });
          if (booking && (booking.bookingStatus === "completed" || booking.paymentStatus === "paid")) {
            await finalizePaidStripeSession({
              stripeSession: object,
              booking,
              paymentDocument,
            });
          }
        }
      }
    } else if (eventType === "checkout.session.expired" || eventType === "checkout.session.async_payment_failed") {
      if (object?.id) {
        await markStripePaymentFailed(object.id, eventType === "checkout.session.expired" ? "expired" : "payment_failed");
      }
    } else if (eventType === "charge.refunded") {
      const paymentIntentId = typeof object?.payment_intent === "string" ? object.payment_intent : "";
      if (paymentIntentId) {
        await markStripePaymentRefunded(paymentIntentId);
      }
    }

    return res.status(200).json({ received: true });
  } catch (error) {
    return next(error);
  }
});

export default router;
