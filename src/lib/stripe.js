import crypto from "node:crypto";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { buildPaymentSuccessNotification, createNotification } from "./notifications.js";
import { getDB } from "../config/db.js";
import { sendPaymentCompletedEmail } from "./email.js";

const STRIPE_API_BASE = "https://api.stripe.com/v1";
const WEBHOOK_TOLERANCE_SECONDS = 300;

export function getStripeSecretKey() {
  return process.env.STRIPE_SECRET_KEY?.trim() || "";
}

export function getStripeWebhookSecret() {
  return process.env.STRIPE_WEBHOOK_SECRET?.trim() || "";
}

export function getStripeCurrency() {
  return (process.env.STRIPE_CURRENCY?.trim() || "bdt").toLowerCase();
}

export function isStripeConfigured() {
  return Boolean(getStripeSecretKey());
}

export function createStripeError(statusCode, message, code = "STRIPE_ERROR") {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

export function bookingIdentifiers(value) {
  const plainId = value?.toString?.() ?? value;
  if (!plainId) return [];
  return ObjectId.isValid(plainId) ? [plainId, new ObjectId(plainId)] : [plainId];
}

export function generateTransactionId() {
  return `CZPAY-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
}

export function computeExpectedBookingAmount(booking) {
  const pricePerPerson = Number(booking?.pricePerPerson ?? booking?.packageSnapshot?.pricePerPerson);
  const guestCount = Number(booking?.guestCount);

  if (Number.isFinite(pricePerPerson) && pricePerPerson > 0 && Number.isInteger(guestCount) && guestCount > 0) {
    const calculated = pricePerPerson * guestCount;
    if (Number.isSafeInteger(calculated) && calculated > 0) {
      return calculated;
    }
  }

  const storedTotal = Number(booking?.totalAmount);
  if (Number.isFinite(storedTotal) && storedTotal > 0) {
    return storedTotal;
  }

  throw createStripeError(409, "This booking does not have a valid payable amount.", "INVALID_BOOKING_AMOUNT");
}

function appendFormValue(searchParams, key, value) {
  if (value === undefined || value === null || value === "") return;
  searchParams.append(key, String(value));
}

export async function stripeRequest(endpoint, { method = "GET", params } = {}) {
  const secretKey = getStripeSecretKey();
  if (!secretKey) {
    throw createStripeError(
      503,
      "Payment gateway configuration is required before online payment can be completed.",
      "PAYMENT_GATEWAY_NOT_CONFIGURED",
    );
  }

  let body;
  const headers = {
    Authorization: `Bearer ${secretKey}`,
  };

  if (params && method !== "GET") {
    const searchParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      appendFormValue(searchParams, key, value);
    }
    body = searchParams.toString();
    headers["Content-Type"] = "application/x-www-form-urlencoded";
  }

  let response;
  try {
    response = await fetch(`${STRIPE_API_BASE}${endpoint}`, {
      method,
      headers,
      body,
    });
  } catch {
    throw createStripeError(502, "Unable to reach the payment gateway. Please try again shortly.", "STRIPE_UNAVAILABLE");
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const stripeMessage = payload?.error?.message;
    const isClientError = response.status >= 400 && response.status < 500;
    const safeMessage = isClientError && typeof stripeMessage === "string" && stripeMessage.length <= 240
      ? stripeMessage
      : "The payment gateway rejected the request. Please try again.";
    throw createStripeError(isClientError ? 400 : 502, safeMessage, payload?.error?.code || "STRIPE_API_ERROR");
  }

  return payload;
}

export async function createCheckoutSession({
  amountMinor,
  currency,
  productName,
  description,
  customerEmail,
  bookingId,
  bookingNumber,
  customerId,
  transactionId,
  successUrl,
  cancelUrl,
}) {
  return stripeRequest("/checkout/sessions", {
    method: "POST",
    params: {
      mode: "payment",
      "line_items[0][quantity]": 1,
      "line_items[0][price_data][currency]": currency,
      "line_items[0][price_data][unit_amount]": amountMinor,
      "line_items[0][price_data][product_data][name]": productName,
      "line_items[0][price_data][product_data][description]": description,
      customer_email: customerEmail || undefined,
      client_reference_id: bookingId,
      success_url: successUrl,
      cancel_url: cancelUrl,
      "metadata[bookingId]": bookingId,
      "metadata[bookingNumber]": bookingNumber,
      "metadata[customerId]": customerId,
      "metadata[transactionId]": transactionId,
      "metadata[expectedAmountMinor]": amountMinor,
    },
  });
}

export async function retrieveCheckoutSession(sessionId) {
  return stripeRequest(`/checkout/sessions/${encodeURIComponent(sessionId)}`);
}

export function verifyStripeWebhookSignature(rawBody, signatureHeader, secret = getStripeWebhookSecret()) {
  if (!secret || typeof signatureHeader !== "string" || !Buffer.isBuffer(rawBody)) {
    return false;
  }

  const parts = signatureHeader.split(",").map((part) => part.trim());
  let timestamp = "";
  const signatures = [];

  for (const part of parts) {
    const separatorIndex = part.indexOf("=");
    if (separatorIndex === -1) continue;
    const key = part.slice(0, separatorIndex);
    const value = part.slice(separatorIndex + 1);
    if (key === "t") timestamp = value;
    if (key === "v1" && /^[0-9a-f]{64}$/i.test(value)) signatures.push(value);
  }

  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) {
    return false;
  }

  const timestampSeconds = Number(timestamp);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(timestampSeconds) || Math.abs(nowSeconds - timestampSeconds) > WEBHOOK_TOLERANCE_SECONDS) {
    return false;
  }

  const signedPayload = Buffer.concat([Buffer.from(`${timestamp}.`, "utf8"), rawBody]);
  const expectedDigest = crypto.createHmac("sha256", secret).update(signedPayload).digest();

  return signatures.some((signature) => {
    const receivedDigest = Buffer.from(signature, "hex");
    if (receivedDigest.length !== expectedDigest.length) return false;
    return crypto.timingSafeEqual(receivedDigest, expectedDigest);
  });
}

export function validateStripeSessionAgainstBooking(stripeSession, booking, expectedCurrency = getStripeCurrency()) {
  const plainBookingId = booking._id.toString();
  const expectedAmount = computeExpectedBookingAmount(booking);
  const expectedAmountMinor = Math.round(expectedAmount * 100);
  const sessionCurrency = typeof stripeSession?.currency === "string" ? stripeSession.currency.toLowerCase() : "";
  const sessionAmountMinor = Number(stripeSession?.amount_total);
  const metadataBookingId = stripeSession?.metadata?.bookingId || stripeSession?.client_reference_id || "";

  if (metadataBookingId !== plainBookingId) {
    throw createStripeError(400, "Payment session does not match this booking.", "PAYMENT_BOOKING_MISMATCH");
  }

  if (stripeSession?.metadata?.customerId && stripeSession.metadata.customerId !== String(booking.customerId)) {
    throw createStripeError(403, "Payment session does not belong to this customer.", "PAYMENT_CUSTOMER_MISMATCH");
  }

  if (sessionCurrency !== expectedCurrency || !Number.isFinite(sessionAmountMinor) || sessionAmountMinor !== expectedAmountMinor) {
    throw createStripeError(409, "Payment amount verification failed.", "PAYMENT_AMOUNT_MISMATCH");
  }

  return { expectedAmount, expectedAmountMinor, expectedCurrency };
}

export async function finalizePaidStripeSession({ stripeSession, booking, paymentDocument = null }) {
  const paymentsCollection = getCollection("payments");
  const bookingsCollection = getCollection("bookings");
  const { expectedAmount, expectedCurrency } = validateStripeSessionAgainstBooking(
    stripeSession,
    booking,
    paymentDocument?.currency || getStripeCurrency(),
  );
  const now = new Date();
  const paymentIntentId = typeof stripeSession.payment_intent === "string" ? stripeSession.payment_intent : null;
  const bookingIds = bookingIdentifiers(booking._id);

  let finalizedPayment = await paymentsCollection.findOne({
    bookingId: { $in: bookingIds },
    status: "paid",
  });

  if (!finalizedPayment) {
    try {
      if (paymentDocument) {
        await paymentsCollection.updateOne(
          { _id: paymentDocument._id, status: { $ne: "refunded" } },
          {
            $set: {
              status: "paid",
              amount: expectedAmount,
              currency: expectedCurrency,
              paymentMethod: "Stripe",
              gateway: "stripe",
              stripeSessionId: stripeSession.id,
              stripePaymentIntentId: paymentIntentId,
              paidAt: now,
              paymentDate: now,
              updatedAt: now,
            },
          },
        );
        finalizedPayment = await paymentsCollection.findOne({ _id: paymentDocument._id });
      } else {
        const transactionId = stripeSession.metadata?.transactionId || generateTransactionId();
        const existingBySession = await paymentsCollection.findOne({ stripeSessionId: stripeSession.id });
        if (existingBySession) {
          await paymentsCollection.updateOne(
            { _id: existingBySession._id, status: { $ne: "refunded" } },
            {
              $set: {
                status: "paid",
                amount: expectedAmount,
                currency: expectedCurrency,
                paymentMethod: "Stripe",
                gateway: "stripe",
                stripePaymentIntentId: paymentIntentId,
                paidAt: existingBySession.paidAt || now,
                paymentDate: existingBySession.paymentDate || now,
                updatedAt: now,
              },
            },
          );
          finalizedPayment = await paymentsCollection.findOne({ _id: existingBySession._id });
        } else {
          const newPayment = {
            transactionId,
            bookingId: booking._id,
            bookingNumber: booking.bookingNumber || booking._id.toString(),
            customerId: booking.customerId,
            managerId: booking.managerId || null,
            amount: expectedAmount,
            currency: expectedCurrency,
            status: "paid",
            paymentMethod: "Stripe",
            gateway: "stripe",
            stripeSessionId: stripeSession.id,
            stripePaymentIntentId: paymentIntentId,
            paidAt: now,
            paymentDate: now,
            createdAt: now,
            updatedAt: now,
          };
          const inserted = await paymentsCollection.insertOne(newPayment);
          finalizedPayment = { ...newPayment, _id: inserted.insertedId };
        }
      }
    } catch (error) {
      if (error?.code !== 11000) throw error;
      finalizedPayment = await paymentsCollection.findOne({
        bookingId: { $in: bookingIds },
        status: { $in: ["paid", "refunded"] },
      });
    }
  }

  await bookingsCollection.updateOne(
    { _id: booking._id, paymentStatus: { $ne: "refunded" } },
    { $set: { paymentStatus: "paid", updatedAt: now } },
  );

  if (finalizedPayment) {
    const notification = buildPaymentSuccessNotification(booking, finalizedPayment);
    if (notification.userId) await createNotification(notification);
    const customerUser = await getDB().collection("user").findOne({
      $or: [{ id: booking.customerId }, { _id: booking.customerId }, ...(ObjectId.isValid(String(booking.customerId)) ? [{ _id: new ObjectId(String(booking.customerId)) }] : [])],
    });
    await sendPaymentCompletedEmail({
      to: customerUser?.email,
      customerName: customerUser?.name,
      booking,
      payment: finalizedPayment,
    }).catch(() => null);
  }

  return finalizedPayment;
}

export async function markStripePaymentFailed(stripeSessionId, reason = "failed") {
  if (!stripeSessionId) return null;
  const now = new Date();
  const paymentsCollection = getCollection("payments");
  const paymentDocument = await paymentsCollection.findOne({ stripeSessionId });

  if (!paymentDocument || ["paid", "refunded"].includes(paymentDocument.status)) {
    return paymentDocument;
  }

  await paymentsCollection.updateOne(
    { _id: paymentDocument._id, status: "pending" },
    {
      $set: {
        status: "failed",
        failureReason: reason,
        updatedAt: now,
      },
    },
  );

  return paymentsCollection.findOne({ _id: paymentDocument._id });
}

export async function markStripePaymentRefunded(paymentIntentId) {
  if (!paymentIntentId) return null;
  const now = new Date();
  const paymentsCollection = getCollection("payments");
  const paymentDocument = await paymentsCollection.findOne({
    stripePaymentIntentId: paymentIntentId,
    status: "paid",
  });

  if (!paymentDocument) return null;

  await paymentsCollection.updateOne(
    { _id: paymentDocument._id, status: "paid" },
    {
      $set: {
        status: "refunded",
        refundedAt: now,
        updatedAt: now,
      },
    },
  );

  await getCollection("bookings").updateOne(
    { _id: { $in: bookingIdentifiers(paymentDocument.bookingId) } },
    { $set: { paymentStatus: "refunded", updatedAt: now } },
  );

  return paymentsCollection.findOne({ _id: paymentDocument._id });
}
