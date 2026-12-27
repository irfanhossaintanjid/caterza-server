import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getTrustedSession } from "../middleware/auth.js";
import { createBookingInvoicePdf, createPaymentReceiptPdf } from "../lib/pdf.js";

const router = express.Router();
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 50;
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

async function getCustomerSession(req) {
  const session = getTrustedSession(req);

  if (!session?.user) {
    const error = new Error("You must be signed in to view your payment history.");
    error.statusCode = 401;
    throw error;
  }

  const role = session.user.role || "customer";
  if (role !== "customer") {
    const error = new Error("This payment history is available for customer accounts only.");
    error.statusCode = 403;
    throw error;
  }

  return { session, role };
}

function paymentProjection() {
  return {
    transactionId: 1,
    bookingId: 1,
    amount: 1,
    totalAmount: 1,
    status: 1,
    paymentMethod: 1,
    method: 1,
    gateway: 1,
    provider: 1,
    paymentDate: 1,
    paidAt: 1,
    createdAt: 1,
  };
}

function serializePayment(payment, booking) {
  const bookingSnapshot = booking?.packageSnapshot || {};
  const bookingId = toPlainId(payment.bookingId);

  return {
    _id: toPlainId(payment._id),
    transactionId: payment.transactionId || `TXN-${toPlainId(payment._id)}`,
    bookingId,
    bookingNumber: booking?.bookingNumber || bookingId || "Booking reference unavailable",
    packageName: bookingSnapshot.name || booking?.packageName || "Catering package",
    paymentDate: payment.paidAt || payment.paymentDate || payment.createdAt || null,
    paymentMethod: payment.paymentMethod || payment.method || payment.gateway || payment.provider || "Not specified",
    amount: toAmount(payment.amount ?? payment.totalAmount ?? booking?.totalAmount),
    status: payment.status || "unpaid",
  };
}

function serializeUser(session, role) {
  return {
    name: session.user.name || "Caterza customer",
    email: session.user.email,
    image: session.user.image || null,
    role,
  };
}

function buildStats(payments) {
  return payments.reduce(
    (summary, payment) => {
      if (["paid", "refunded"].includes(payment.status)) summary.successfulTransactions += 1;
      if (payment.status === "pending") summary.pendingPayments += 1;
      if (payment.status === "failed") summary.failedTransactions += 1;
      if (payment.status === "paid") summary.totalAmountPaid += payment.amount;
      return summary;
    },
    {
      totalAmountPaid: 0,
      successfulTransactions: 0,
      pendingPayments: 0,
      failedTransactions: 0,
    },
  );
}

function buildPaymentDateFilter(paymentDate) {
  const parsedDate = new Date(`${paymentDate}T00:00:00.000Z`);
  if (Number.isNaN(parsedDate.getTime())) return null;
  const nextDate = new Date(parsedDate);
  nextDate.setUTCDate(nextDate.getUTCDate() + 1);

  return {
    $or: [
      { paidAt: { $gte: parsedDate, $lt: nextDate } },
      { paymentDate: { $gte: parsedDate, $lt: nextDate } },
      { createdAt: { $gte: parsedDate, $lt: nextDate } },
      { paidAt: new RegExp(`^${escapeRegex(paymentDate)}`) },
      { paymentDate: new RegExp(`^${escapeRegex(paymentDate)}`) },
      { createdAt: new RegExp(`^${escapeRegex(paymentDate)}`) },
    ],
  };
}

router.get("/payments", async (req, res, next) => {
  try {
    const { session, role } = await getCustomerSession(req);
    const bookingsCollection = getCollection("bookings");
    const paymentsCollection = getCollection("payments");
    const bookingDocuments = await bookingsCollection.find(
      { customerId: session.user.id },
      { projection: { bookingNumber: 1, packageName: 1, packageSnapshot: 1, totalAmount: 1 } },
    ).toArray();
    const bookingMap = new Map(bookingDocuments.map((booking) => [toPlainId(booking._id), booking]));
    const bookingIds = bookingDocuments.map((booking) => toPlainId(booking._id));
    const paymentBookingIds = bookingIds.flatMap((bookingId) => (ObjectId.isValid(bookingId) ? [bookingId, new ObjectId(bookingId)] : [bookingId]));
    const requestedPage = toPositiveInteger(req.query.page, 1);
    const limit = Math.min(toPositiveInteger(req.query.limit, DEFAULT_LIMIT), MAX_LIMIT);
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const paymentDate = typeof req.query.paymentDate === "string" ? req.query.paymentDate.trim() : "";

    if (!status || PAYMENT_STATUSES.has(status)) {
      // Continue with the requested filter when it is empty or valid.
    } else {
      return res.status(400).json({ message: "Invalid payment status filter." });
    }

    if (paymentDate && !buildPaymentDateFilter(paymentDate)) {
      return res.status(400).json({ message: "Invalid payment date filter." });
    }

    const filter = { bookingId: { $in: paymentBookingIds } };
    const conditions = [];

    if (status) conditions.push({ status });
    if (paymentDate) conditions.push(buildPaymentDateFilter(paymentDate));
    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      const matchingBookingIds = bookingDocuments
        .filter((booking) => expression.test(booking.bookingNumber || "") || expression.test(booking.packageName || "") || expression.test(booking.packageSnapshot?.name || ""))
        .flatMap((booking) => {
          const bookingId = toPlainId(booking._id);
          return ObjectId.isValid(bookingId) ? [bookingId, new ObjectId(bookingId)] : [bookingId];
        });
      conditions.push({ $or: [{ transactionId: expression }, { bookingId: { $in: matchingBookingIds } }] });
    }

    if (conditions.length) filter.$and = conditions;

    const totalPayments = paymentBookingIds.length ? await paymentsCollection.countDocuments(filter) : 0;
    const totalPages = totalPayments ? Math.ceil(totalPayments / limit) : 0;
    const currentPage = totalPages ? Math.min(requestedPage, totalPages) : 1;
    const [paymentDocuments, allPaymentDocuments] = paymentBookingIds.length
      ? await Promise.all([
          paymentsCollection.find(filter, { projection: paymentProjection() }).sort({ paidAt: -1, paymentDate: -1, createdAt: -1, _id: -1 }).skip((currentPage - 1) * limit).limit(limit).toArray(),
          paymentsCollection.find({ bookingId: { $in: paymentBookingIds } }, { projection: paymentProjection() }).toArray(),
        ])
      : [[], []];
    const serializedPayments = paymentDocuments.map((payment) => serializePayment(payment, bookingMap.get(toPlainId(payment.bookingId))));
    const allSerializedPayments = allPaymentDocuments.map((payment) => serializePayment(payment, bookingMap.get(toPlainId(payment.bookingId))));

    return res.status(200).json({
      data: serializedPayments,
      user: serializeUser(session, role),
      stats: buildStats(allSerializedPayments),
      totalPayments,
      currentPage,
      totalPages,
      limit,
      pagination: { totalPayments, currentPage, totalPages, limit },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/bookings/:id/invoice", async (req, res, next) => {
  try {
    const { session } = await getCustomerSession(req);
    const bookingId = ObjectId.isValid(req.params.id) ? new ObjectId(req.params.id) : null;
    if (!bookingId) {
      return res.status(400).json({ message: "Invalid booking ID." });
    }

    const booking = await getCollection("bookings").findOne({
      _id: bookingId,
      customerId: session.user.id,
    });
    if (!booking) {
      return res.status(404).json({ message: "Booking not found." });
    }

    const payment = await getCollection("payments").findOne({
      bookingId: { $in: [bookingId, bookingId.toString()] },
    }, { sort: { paidAt: -1, paymentDate: -1, createdAt: -1, _id: -1 } });
    const pdfBytes = await createBookingInvoicePdf({
      booking,
      payment,
      customer: { name: session.user.name, email: session.user.email },
    });
    const safeBookingNumber = String(booking.bookingNumber || bookingId.toString()).replace(/[^A-Za-z0-9_-]/g, "");

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="Caterza-Invoice-${safeBookingNumber}.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Length", pdfBytes.length);
    return res.status(200).send(Buffer.from(pdfBytes));
  } catch (error) {
    return next(error);
  }
});

router.get("/payments/:id/receipt", async (req, res, next) => {
  try {
    const { session } = await getCustomerSession(req);
    const paymentId = ObjectId.isValid(req.params.id) ? new ObjectId(req.params.id) : null;

    if (!paymentId) {
      return res.status(400).json({ message: "Invalid payment ID." });
    }

    const payment = await getCollection("payments").findOne({ _id: paymentId });
    if (!payment) {
      return res.status(404).json({ message: "Payment record not found." });
    }

    const bookingId = toPlainId(payment.bookingId);
    const bookingIdentifiers = ObjectId.isValid(bookingId) ? [bookingId, new ObjectId(bookingId)] : [bookingId];
    const booking = await getCollection("bookings").findOne({
      _id: { $in: bookingIdentifiers },
      customerId: session.user.id,
    });

    if (!booking) {
      return res.status(404).json({ message: "Payment record not found." });
    }

    if (!["paid", "refunded"].includes(payment.status)) {
      return res.status(409).json({ message: "A receipt is available only after the payment is completed." });
    }

    const pdfBytes = await createPaymentReceiptPdf({
      payment,
      booking,
      customer: { name: session.user.name, email: session.user.email },
    });
    const safeTransactionId = String(payment.transactionId || paymentId.toString()).replace(/[^A-Za-z0-9_-]/g, "");

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="Caterza-Receipt-${safeTransactionId}.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Length", pdfBytes.length);
    return res.status(200).send(Buffer.from(pdfBytes));
  } catch (error) {
    return next(error);
  }
});

export default router;
