import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getTrustedSession } from "../middleware/auth.js";
import { sendBookingRequestReceivedEmail } from "../lib/email.js";

const router = express.Router();
const MAX_SPECIAL_REQUIREMENTS_LENGTH = 2000;
const MAX_LOCATION_LENGTH = 300;
const MAX_EVENT_TYPE_LENGTH = 120;

function createBookingError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function readText(body, field, { required = true, maxLength, label }) {
  const value = body[field];

  if (value === undefined || value === null) {
    if (required) throw createBookingError(400, `${label} is required.`);
    return "";
  }

  if (typeof value !== "string") {
    throw createBookingError(400, `${label} must be text.`);
  }

  const trimmedValue = value.trim();
  if (required && !trimmedValue) {
    throw createBookingError(400, `${label} is required.`);
  }

  if (maxLength && trimmedValue.length > maxLength) {
    throw createBookingError(400, `${label} must be ${maxLength} characters or fewer.`);
  }

  return trimmedValue;
}

function readGuestCount(value) {
  const guestCount = Number(value);
  if (!Number.isSafeInteger(guestCount) || guestCount < 1) {
    throw createBookingError(400, "Guest count must be a positive whole number.");
  }

  return guestCount;
}

function readEventDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw createBookingError(400, "Choose a valid event date.");
  }

  const eventDate = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(eventDate.getTime())) {
    throw createBookingError(400, "Choose a valid event date.");
  }

  const today = new Date();
  const todayUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  if (eventDate < todayUtc) {
    throw createBookingError(400, "Event date cannot be in the past.");
  }

  return eventDate;
}

function getPackageQuery(packageId) {
  if (typeof packageId !== "string" || !packageId.trim()) {
    throw createBookingError(400, "A valid package ID is required.");
  }

  const value = packageId.trim();
  return ObjectId.isValid(value)
    ? { $or: [{ _id: new ObjectId(value) }, { _id: value }] }
    : { _id: value };
}

function getCategoryQuery(categoryId) {
  const value = toPlainId(categoryId);
  if (!value) return null;

  return ObjectId.isValid(value)
    ? { $or: [{ _id: new ObjectId(value) }, { _id: value }] }
    : { _id: value };
}

function createBookingNumber() {
  const timestamp = Date.now().toString(36).toUpperCase();
  const randomPart = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `CZ-${timestamp}-${randomPart}`;
}

function serializeCreatedBooking(booking) {
  return {
    _id: toPlainId(booking._id),
    bookingNumber: booking.bookingNumber,
    bookingStatus: booking.bookingStatus,
    paymentStatus: booking.paymentStatus,
    totalAmount: booking.totalAmount,
    eventDate: booking.eventDate,
  };
}

async function getCustomerSession(req) {
  const session = getTrustedSession(req);

  if (!session?.user) {
    throw createBookingError(401, "You must be signed in to create a booking.");
  }

  if ((session.user.role || "customer") !== "customer") {
    throw createBookingError(403, "Only customer accounts can create bookings.");
  }

  return session;
}

router.post("/bookings", async (req, res, next) => {
  try {
    const session = await getCustomerSession(req);
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const idempotencyKey = String(req.get("Idempotency-Key") || body.idempotencyKey || "").trim();

    if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      throw createBookingError(400, "A valid booking request key is required.");
    }

    const bookingsCollection = getCollection("bookings");
    const existingBooking = await bookingsCollection.findOne({
      customerId: session.user.id,
      idempotencyKey,
    });

    if (existingBooking) {
      return res.status(200).json({
        success: true,
        replayed: true,
        message: "This booking request was already submitted.",
        data: serializeCreatedBooking(existingBooking),
      });
    }

    const packageDocument = await getCollection("packages").findOne(
      { $and: [{ isActive: { $ne: false } }, getPackageQuery(body.packageId)] },
      {
        projection: {
          managerId: 1,
          categoryId: 1,
          name: 1,
          description: 1,
          additionalInfo: 1,
          image: 1,
          pricePerPerson: 1,
          minGuests: 1,
          menuItems: 1,
          isActive: 1,
        },
      },
    );

    if (!packageDocument) {
      throw createBookingError(404, "The selected package is unavailable.");
    }

    const eventType = readText(body, "eventType", { label: "Event type", maxLength: MAX_EVENT_TYPE_LENGTH });
    const eventLocation = readText(body, "eventLocation", { label: "Event location", maxLength: MAX_LOCATION_LENGTH });
    const specialRequirements = readText(body, "specialRequirements", { required: false, label: "Special requirements", maxLength: MAX_SPECIAL_REQUIREMENTS_LENGTH });
    const eventDate = readEventDate(body.eventDate);
    const guestCount = readGuestCount(body.guestCount);
    const minGuests = Number(packageDocument.minGuests);

    if (Number.isFinite(minGuests) && guestCount < minGuests) {
      throw createBookingError(400, `This package requires at least ${minGuests} guests.`);
    }

    const pricePerPerson = Number(packageDocument.pricePerPerson);
    if (!Number.isFinite(pricePerPerson) || pricePerPerson < 0) {
      throw createBookingError(409, "The selected package has an invalid price and cannot be booked.");
    }

    const totalAmount = pricePerPerson * guestCount;
    if (!Number.isSafeInteger(totalAmount)) {
      throw createBookingError(400, "The booking amount is outside the supported range.");
    }

    const categoryQuery = getCategoryQuery(packageDocument.categoryId);
    const categoryDocument = categoryQuery
      ? await getCollection("categories").findOne(
        { $and: [{ isActive: { $ne: false } }, categoryQuery] },
        { projection: { name: 1 } },
      )
      : null;
    const now = new Date();
    const booking = {
      bookingNumber: createBookingNumber(),
      customerId: session.user.id,
      managerId: packageDocument.managerId || null,
      packageId: packageDocument._id,
      eventType,
      eventDate,
      eventLocation,
      guestCount,
      specialRequirements,
      pricePerPerson,
      totalAmount,
      bookingStatus: "pending",
      paymentStatus: "unpaid",
      idempotencyKey,
      packageSnapshot: {
        packageId: toPlainId(packageDocument._id),
        name: packageDocument.name || "Catering package",
        description: packageDocument.description || "",
        additionalInfo: packageDocument.additionalInfo || "",
        image: packageDocument.image || "",
        category: categoryDocument?.name || "Uncategorized",
        pricePerPerson,
        minGuests: Number.isFinite(minGuests) ? minGuests : null,
        menuItems: Array.isArray(packageDocument.menuItems)
          ? packageDocument.menuItems.map((item) => ({
              _id: toPlainId(item._id),
              name: item.name || "Menu item",
              description: item.description || "",
              category: item.category || "",
              ...(typeof item.image === "string" && item.image.trim() ? { image: item.image.trim() } : {}),
            }))
          : [],
      },
      createdAt: now,
      updatedAt: now,
    };

    try {
      const result = await bookingsCollection.insertOne(booking);
      booking._id = result.insertedId;
    } catch (error) {
      if (error?.code !== 11000) throw error;

      const concurrentBooking = await bookingsCollection.findOne({
        customerId: session.user.id,
        idempotencyKey,
      });
      if (!concurrentBooking) throw error;

      return res.status(200).json({
        success: true,
        replayed: true,
        message: "This booking request was already submitted.",
        data: serializeCreatedBooking(concurrentBooking),
      });
    }

    await sendBookingRequestReceivedEmail({
      to: session.user.email,
      customerName: session.user.name,
      booking,
    }).catch(() => null);

    return res.status(201).json({
      success: true,
      message: "Booking request submitted successfully.",
      data: serializeCreatedBooking(booking),
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
