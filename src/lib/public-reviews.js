import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

export function identifierValues(value) {
  const plainId = toPlainId(value);
  if (!plainId) return [];
  return ObjectId.isValid(plainId) ? [plainId, new ObjectId(plainId)] : [plainId];
}

function uniqueValues(values) {
  return [...new Map(values.map((value) => [toPlainId(value), value])).values()];
}

/**
 * Returns public-safe reviews only when the linked booking is completed and paid.
 * Customer emails and internal user IDs are never exposed.
 */
export async function getVerifiedPublicReviews(filter = {}, { limit = 12 } = {}) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 12, 50));
  const reviews = await getCollection("reviews")
    .find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(Math.max(safeLimit * 3, 50))
    .toArray();

  if (!reviews.length) return [];

  const bookingIds = uniqueValues(reviews.flatMap((review) => identifierValues(review.bookingId)));
  const bookings = await getCollection("bookings").find({
    _id: { $in: bookingIds },
    bookingStatus: "completed",
  }, {
    projection: {
      _id: 1,
      paymentStatus: 1,
      packageId: 1,
      packageName: 1,
      packageSnapshot: 1,
    },
  }).toArray();

  const bookingMap = new Map(bookings.map((booking) => [toPlainId(booking._id), booking]));
  const paidPayments = await getCollection("payments").find({
    bookingId: { $in: bookingIds },
    status: "paid",
  }, { projection: { bookingId: 1 } }).toArray();
  const paidBookingIds = new Set(paidPayments.map((payment) => toPlainId(payment.bookingId)));

  const verifiedReviews = reviews.filter((review) => {
    const booking = bookingMap.get(toPlainId(review.bookingId));
    if (!booking) return false;
    return booking.paymentStatus === "paid" || paidBookingIds.has(toPlainId(booking._id));
  }).slice(0, safeLimit);

  if (!verifiedReviews.length) return [];

  const customerIds = uniqueValues(verifiedReviews.flatMap((review) => identifierValues(review.customerId)));
  const customers = customerIds.length
    ? await getCollection("user").find({
      $or: [{ id: { $in: customerIds } }, { _id: { $in: customerIds } }],
    }, { projection: { id: 1, _id: 1, name: 1 } }).toArray()
    : [];
  const customerMap = new Map();
  for (const customer of customers) {
    for (const id of [customer.id, customer._id].filter(Boolean)) customerMap.set(toPlainId(id), customer);
  }

  return verifiedReviews.map((review) => {
    const booking = bookingMap.get(toPlainId(review.bookingId));
    const snapshot = booking?.packageSnapshot || {};
    const customer = customerMap.get(toPlainId(review.customerId));
    const customerName = typeof customer?.name === "string" && customer.name.trim()
      ? customer.name.trim()
      : "Verified Customer";

    return {
      _id: toPlainId(review._id),
      packageId: toPlainId(review.packageId || snapshot.packageId || booking?.packageId || null),
      packageName: review.packageName || snapshot.name || booking?.packageName || "Catering package",
      packageImage: snapshot.image || "",
      packageCategory: snapshot.category || "",
      customerName,
      rating: Number(review.rating) || 0,
      comment: review.comment || "",
      createdAt: review.createdAt || null,
    };
  });
}

export function summarizeReviews(reviews) {
  if (!Array.isArray(reviews) || reviews.length === 0) {
    return { count: 0, averageRating: 0 };
  }

  const total = reviews.reduce((sum, review) => sum + (Number(review.rating) || 0), 0);
  return {
    count: reviews.length,
    averageRating: Math.round((total / reviews.length) * 10) / 10,
  };
}
