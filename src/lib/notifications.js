import { getCollection } from "../config/collections.js";

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

export function serializeNotification(notification) {
  return {
    _id: toPlainId(notification._id),
    type: notification.type || "info",
    title: notification.title || "Notification",
    message: notification.message || "",
    bookingId: toPlainId(notification.bookingId || null),
    bookingNumber: notification.bookingNumber || null,
    packageName: notification.packageName || null,
    link: notification.link || null,
    isRead: notification.isRead === true,
    createdAt: notification.createdAt || null,
    readAt: notification.readAt || null,
  };
}

export async function createNotification({ userId, type = "info", title, message, bookingId = null, bookingNumber = null, packageName = null, link = null, dedupeKey = null }) {
  const plainUserId = toPlainId(userId);
  if (!plainUserId || !title || !message) return null;

  const now = new Date();
  const notification = {
    userId: plainUserId,
    type,
    title,
    message,
    bookingId: bookingId ? toPlainId(bookingId) : null,
    bookingNumber: bookingNumber || null,
    packageName: packageName || null,
    link: link || null,
    isRead: false,
    readAt: null,
    createdAt: now,
    updatedAt: now,
    ...(dedupeKey ? { dedupeKey } : {}),
  };

  try {
    const notificationsCollection = getCollection("notifications");

    if (dedupeKey) {
      const result = await notificationsCollection.updateOne(
        { dedupeKey },
        { $setOnInsert: notification },
        { upsert: true },
      );
      if (!result.upsertedCount) return null;
      return { ...notification, _id: result.upsertedId };
    }

    const result = await notificationsCollection.insertOne(notification);
    return { ...notification, _id: result.insertedId };
  } catch (error) {
    if (error?.code === 11000) return null;
    console.error("Unable to create notification:", error);
    return null;
  }
}

export function buildBookingStatusNotification(booking, nextStatus) {
  const bookingId = toPlainId(booking._id);
  const bookingNumber = booking.bookingNumber || bookingId;
  const packageName = booking.packageSnapshot?.name || booking.packageName || "your catering package";
  const contentByStatus = {
    confirmed: {
      type: "booking_accepted",
      title: "Booking accepted",
      message: `Your booking #${bookingNumber} for ${packageName} has been accepted and confirmed.`,
    },
    rejected: {
      type: "booking_rejected",
      title: "Booking request rejected",
      message: `Your booking request #${bookingNumber} for ${packageName} was rejected by the catering manager.`,
    },
    preparation: {
      type: "booking_status",
      title: "Event preparation started",
      message: `The catering team has started preparing for your booking #${bookingNumber} (${packageName}).`,
    },
    in_progress: {
      type: "booking_status",
      title: "Catering service in progress",
      message: `Your catering service for booking #${bookingNumber} (${packageName}) is now in progress.`,
    },
    completed: {
      type: "booking_status",
      title: "Event completed",
      message: `Your booking #${bookingNumber} (${packageName}) is completed. You can now make the full payment from your dashboard.`,
    },
    cancelled: {
      type: "booking_cancelled",
      title: "Booking cancelled",
      message: `Your booking #${bookingNumber} (${packageName}) has been cancelled.`,
    },
  };
  const content = contentByStatus[nextStatus] || {
    type: "booking_status",
    title: "Booking status updated",
    message: `Your booking #${bookingNumber} (${packageName}) status is now ${String(nextStatus || "updated").replaceAll("_", " ")}.`,
  };

  return {
    userId: toPlainId(booking.customerId),
    ...content,
    bookingId,
    bookingNumber,
    packageName,
    link: `/dashboard/bookings/${bookingId}`,
    dedupeKey: `booking-status:${bookingId}:${nextStatus}`,
  };
}

export function buildPaymentSuccessNotification(booking, payment) {
  const bookingId = toPlainId(booking._id);
  const bookingNumber = booking.bookingNumber || bookingId;
  const packageName = booking.packageSnapshot?.name || booking.packageName || "your catering package";
  const amount = Number(payment?.amount);
  const amountText = Number.isFinite(amount) && amount > 0 ? ` of ৳${amount.toLocaleString("en-US")}` : "";

  return {
    userId: toPlainId(booking.customerId),
    type: "payment_success",
    title: "Payment successful",
    message: `Your payment${amountText} for booking #${bookingNumber} (${packageName}) was successful.`,
    bookingId,
    bookingNumber,
    packageName,
    link: `/dashboard/bookings/${bookingId}`,
    dedupeKey: `payment-success:${bookingId}`,
  };
}
