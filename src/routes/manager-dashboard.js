import express from "express";
import { ObjectId } from "mongodb";
import { getAuth } from "../config/auth.js";
import { getCollection } from "../config/collections.js";
import { getDB } from "../config/db.js";

const router = express.Router();
const BOOKING_STATUSES = new Set(["pending", "confirmed", "rejected", "cancelled", "preparation", "in_progress", "completed"]);
const UPCOMING_STATUSES = new Set(["confirmed", "preparation", "in_progress"]);
const MANAGER_BOOKING_SORTS = {
  newest: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  eventSoonest: { eventDate: 1, createdAt: -1, _id: -1 },
  eventLatest: { eventDate: -1, createdAt: -1, _id: -1 },
};
const MANAGER_BOOKING_TRANSITIONS = {
  pending: new Set(["confirmed", "rejected"]),
  confirmed: new Set(["preparation"]),
  preparation: new Set(["in_progress"]),
  in_progress: new Set(["completed"]),
  rejected: new Set(),
  cancelled: new Set(),
  completed: new Set(),
};
const MANAGER_EVENT_STATUSES = new Set(["confirmed", "preparation", "in_progress", "completed"]);
const MANAGER_PAYMENT_STATUSES = new Set(["unpaid", "pending", "paid", "failed", "refunded"]);
const MANAGER_PAYMENT_SORTS = {
  newest: { paidAt: -1, paymentDate: -1, createdAt: -1, _id: -1 },
  oldest: { paidAt: 1, paymentDate: 1, createdAt: 1, _id: 1 },
};
const MAX_MANAGER_PROFILE_TEXT = 500;
const MAX_MANAGER_PROFILE_URL = 2048;
const PACKAGE_SORTS = {
  default: { createdAt: -1, _id: -1 },
  priceAsc: { pricePerPerson: 1, _id: 1 },
  priceDesc: { pricePerPerson: -1, _id: 1 },
};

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

function managerIdentifiers(userId) {
  const identifiers = [userId];
  if (ObjectId.isValid(userId)) identifiers.push(new ObjectId(userId));
  return identifiers;
}

function managerFilter(userId) {
  return { managerId: { $in: managerIdentifiers(userId) } };
}

function paymentStatusPriority(status) {
  return { paid: 5, refunded: 4, pending: 3, failed: 2, unpaid: 1 }[status] || 0;
}

function buildPaymentStatusMap(payments) {
  const statuses = new Map();

  for (const payment of payments) {
    const bookingId = toPlainId(payment.bookingId);
    const status = payment.status || "unpaid";
    const currentStatus = statuses.get(bookingId);
    if (!currentStatus || paymentStatusPriority(status) > paymentStatusPriority(currentStatus)) {
      statuses.set(bookingId, status);
    }
  }

  return statuses;
}

function getPaymentBookingIds(bookings) {
  const ids = bookings.flatMap((booking) => {
    const plainId = toPlainId(booking._id);
    return ObjectId.isValid(plainId) ? [plainId, new ObjectId(plainId)] : [plainId];
  });

  return [...new Map(ids.map((id) => [id.toString(), id])).values()];
}

function serializeCustomer(userDocument, booking) {
  return {
    name: userDocument?.name || booking.customerName || booking.customer?.name || "Customer",
    email: userDocument?.email || booking.customerEmail || booking.customer?.email || null,
    image: userDocument?.image || booking.customer?.image || null,
  };
}

function serializeBooking(booking, paymentStatusByBooking, userMap) {
  const bookingId = toPlainId(booking._id);
  const packageSnapshot = booking.packageSnapshot || {};
  const paymentStatus = paymentStatusByBooking.get(bookingId) || booking.paymentStatus || "unpaid";
  const customer = serializeCustomer(userMap.get(toPlainId(booking.customerId)), booking);

  return {
    _id: bookingId,
    bookingNumber: booking.bookingNumber || bookingId,
    customer,
    packageName: packageSnapshot.name || booking.packageName || "Catering package",
    packageImage: packageSnapshot.image || booking.packageImage || null,
    category: packageSnapshot.category || booking.packageCategory || "Uncategorized",
    eventType: booking.eventType || booking.eventCategory || booking.occasion || "Not specified",
    eventDate: booking.eventDate || null,
    eventLocation: booking.eventLocation || booking.venue || booking.location || "Location not provided",
    guestCount: booking.guestCount ?? booking.numberOfGuests ?? null,
    totalAmount: toAmount(booking.totalAmount),
    bookingStatus: BOOKING_STATUSES.has(booking.bookingStatus) ? booking.bookingStatus : "pending",
    paymentStatus,
    createdAt: booking.createdAt || null,
  };
}

async function getManagerSession(req) {
  const session = await getAuth().api.getSession({ headers: req.headers });

  if (!session?.user) {
    return { error: { status: 401, message: "You must be signed in to view the manager dashboard." } };
  }

  if ((session.user.role || "customer").toLowerCase() !== "manager") {
    return { error: { status: 403, message: "This dashboard is available for manager accounts only." } };
  }

  const managerProfile = await getCollection("managerProfiles").findOne(getManagerProfileQuery(session.user.id), { projection: { isActive: 1 } });
  if (managerProfile?.isActive === false) {
    return { error: { status: 403, message: "This manager account has been deactivated by an administrator." } };
  }

  return { session };
}

function getManagerProfileQuery(userId) {
  const identifiers = managerIdentifiers(userId);
  return { $or: [{ userId: { $in: identifiers } }, { _id: { $in: identifiers } }] };
}

function packageIdQuery(id) {
  if (ObjectId.isValid(id)) {
    return { $or: [{ _id: new ObjectId(id) }, { _id: id }] };
  }

  return { _id: id };
}

function serializeManagerPackage(packageDocument, categoryName) {
  return {
    _id: toPlainId(packageDocument._id),
    categoryId: toPlainId(packageDocument.categoryId),
    category: categoryName || "Uncategorized",
    name: packageDocument.name,
    description: packageDocument.description || "",
    additionalInfo: packageDocument.additionalInfo || "",
    image: packageDocument.image || "",
    pricePerPerson: Number(packageDocument.pricePerPerson) || 0,
    minGuests: Number(packageDocument.minGuests) || null,
    menuItems: Array.isArray(packageDocument.menuItems)
      ? packageDocument.menuItems.map((item) => ({
          ...item,
          _id: toPlainId(item._id),
        }))
      : [],
    isActive: packageDocument.isActive !== false,
    createdAt: packageDocument.createdAt || null,
    updatedAt: packageDocument.updatedAt || null,
  };
}

async function getActiveCategory(categoryId) {
  if (!categoryId) return null;

  const query = ObjectId.isValid(categoryId)
    ? { $or: [{ _id: new ObjectId(categoryId) }, { _id: categoryId }], isActive: { $ne: false } }
    : { _id: categoryId, isActive: { $ne: false } };

  return getCollection("categories").findOne(query, { projection: { name: 1 } });
}

function normalizeMenuItems(menuItems) {
  if (!Array.isArray(menuItems)) return [];

  return menuItems
    .filter((item) => item && typeof item.name === "string" && item.name.trim())
    .map((item) => ({
      name: item.name.trim(),
      description: typeof item.description === "string" ? item.description.trim() : "",
      category: typeof item.category === "string" ? item.category.trim() : "",
    }));
}

function validatePackageInput(body) {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const description = typeof body?.description === "string" ? body.description.trim() : "";
  const image = typeof body?.image === "string" ? body.image.trim() : "";
  const categoryId = typeof body?.categoryId === "string" ? body.categoryId.trim() : "";
  const pricePerPerson = Number(body?.pricePerPerson);
  const minGuests = Number(body?.minGuests);
  const menuItems = normalizeMenuItems(body?.menuItems);
  const isActive = typeof body?.isActive === "boolean" ? body.isActive : undefined;
  const additionalInfo = typeof body?.additionalInfo === "string" ? body.additionalInfo.trim() : undefined;

  if (!name || name.length > 120) return { error: "Package name is required and must be 120 characters or fewer." };
  if (!description || description.length > 1000) return { error: "Package description is required and must be 1,000 characters or fewer." };
  if (additionalInfo && additionalInfo.length > 1000) return { error: "Additional package information must be 1,000 characters or fewer." };
  if (image && !/^https?:\/\//i.test(image)) return { error: "Package image must be a valid http or https URL." };
  if (!categoryId) return { error: "A catering category is required." };
  if (!Number.isFinite(pricePerPerson) || pricePerPerson <= 0) return { error: "Price per person must be greater than zero." };
  if (!Number.isInteger(minGuests) || minGuests <= 0) return { error: "Minimum guest count must be a positive whole number." };
  if (menuItems.length > 30) return { error: "A package can contain up to 30 menu items." };

  return {
    value: {
      name,
      description,
      image,
      categoryId: ObjectId.isValid(categoryId) ? new ObjectId(categoryId) : categoryId,
      pricePerPerson,
      minGuests,
      menuItems,
      ...(additionalInfo === undefined ? {} : { additionalInfo }),
      ...(isActive === undefined ? {} : { isActive }),
    },
  };
}

const MANAGER_PACKAGE_PROJECTION = {
  categoryId: 1,
  name: 1,
  description: 1,
  additionalInfo: 1,
  image: 1,
  pricePerPerson: 1,
  minGuests: 1,
  menuItems: 1,
  isActive: 1,
  createdAt: 1,
  updatedAt: 1,
};

function serializeManagerProfile(session, profile) {
  return {
    name: session.user.name || profile?.name || "Manager",
    email: session.user.email || profile?.contactEmail || profile?.email || "",
    image: session.user.image || profile?.image || profile?.logo || null,
    role: "manager",
    businessName: profile?.businessName || profile?.companyName || "Caterza Manager Portal",
  };
}

function createManagerProfileError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function readManagerProfileText(body, field, maxLength, label, required = false) {
  if (body[field] === undefined) {
    if (required) throw createManagerProfileError(400, `${label} is required.`);
    return undefined;
  }

  if (typeof body[field] !== "string") {
    throw createManagerProfileError(400, `${label} must be text.`);
  }

  const value = body[field].trim();
  if (required && !value) throw createManagerProfileError(400, `${label} is required.`);
  if (value.length > maxLength) throw createManagerProfileError(400, `${label} must be ${maxLength} characters or fewer.`);
  return value;
}

function readManagerProfileUrl(body, field, label) {
  if (body[field] === undefined) return undefined;
  if (body[field] === null || body[field] === "") return null;
  if (typeof body[field] !== "string" || body[field].length > MAX_MANAGER_PROFILE_URL) {
    throw createManagerProfileError(400, `${label} URL is invalid.`);
  }

  let imageUrl;
  try {
    imageUrl = new URL(body[field]);
  } catch {
    throw createManagerProfileError(400, `${label} URL is invalid.`);
  }

  if (!["http:", "https:"].includes(imageUrl.protocol)) {
    throw createManagerProfileError(400, `${label} URL is invalid.`);
  }

  return body[field];
}

function serializeManagerBusinessProfile(session, profile) {
  return {
    id: toPlainId(profile?._id) || null,
    businessName: profile?.businessName || profile?.companyName || "Your catering business",
    businessCategory: profile?.businessCategory || profile?.category || "Catering & Events",
    businessDescription: profile?.businessDescription || profile?.description || "Add a short description for your catering business.",
    businessImage: profile?.businessImage || profile?.coverImage || profile?.bannerImage || profile?.businessLogo || null,
    businessAddress: profile?.businessAddress || profile?.address || "Address not added yet",
    contactPhone: profile?.contactPhone || profile?.businessPhone || "",
    manager: {
      name: session.user.name || profile?.name || "Manager",
      email: session.user.email || profile?.contactEmail || profile?.email || "",
      phone: session.user.phone || profile?.managerPhone || "",
      image: session.user.image || null,
    },
    role: "manager",
  };
}

function validateManagerBusinessProfile(body) {
  const businessName = readManagerProfileText(body, "businessName", 120, "Business name", true);
  const businessCategory = readManagerProfileText(body, "businessCategory", 80, "Business category", true);
  const businessDescription = readManagerProfileText(body, "businessDescription", MAX_MANAGER_PROFILE_TEXT, "Business description", true);
  const businessAddress = readManagerProfileText(body, "businessAddress", 240, "Business address", true);
  const contactPhone = readManagerProfileText(body, "contactPhone", 30, "Business contact number");
  const managerName = readManagerProfileText(body, "managerName", 100, "Manager name", true);
  const managerPhone = readManagerProfileText(body, "managerPhone", 30, "Manager contact number");
  const businessImage = readManagerProfileUrl(body, "businessImage", "Business image");

  return {
    businessName,
    businessCategory,
    businessDescription,
    businessAddress,
    ...(contactPhone === undefined ? {} : { contactPhone }),
    ...(managerName === undefined ? {} : { managerName }),
    ...(managerPhone === undefined ? {} : { managerPhone }),
    ...(businessImage === undefined ? {} : { businessImage }),
  };
}

function userLookupIds(bookings) {
  const ids = bookings.flatMap((booking) => {
    const value = toPlainId(booking.customerId);
    return ObjectId.isValid(value) ? [value, new ObjectId(value)] : [value];
  });

  return [...new Map(ids.map((id) => [id.toString(), id])).values()];
}

async function getCustomerMap(bookings) {
  const ids = userLookupIds(bookings);
  if (!ids.length) return new Map();

  const documents = await getDB().collection("user").find(
    { $or: [{ id: { $in: ids } }, { _id: { $in: ids } }] },
    { projection: { id: 1, name: 1, email: 1, image: 1 } },
  ).toArray();

  return new Map(documents.flatMap((document) => {
    const values = [document.id, document._id].filter(Boolean).map(toPlainId);
    return values.map((value) => [value, document]);
  }));
}

async function serializeManagerBookings(bookings) {
  if (!bookings.length) return [];

  const customerMap = await getCustomerMap(bookings);
  const paymentBookingIds = getPaymentBookingIds(bookings);
  const paymentDocuments = paymentBookingIds.length
    ? await getCollection("payments").find(
      { bookingId: { $in: paymentBookingIds } },
      { projection: { bookingId: 1, status: 1 } },
    ).toArray()
    : [];
  const paymentStatusByBooking = buildPaymentStatusMap(paymentDocuments);

  return bookings.map((booking) => serializeBooking(booking, paymentStatusByBooking, customerMap));
}

function managerPaymentProjection() {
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

function serializeManagerPayment(payment, booking, userMap) {
  const bookingId = toPlainId(payment.bookingId);
  const bookingSnapshot = booking?.packageSnapshot || {};
  const customer = serializeCustomer(userMap.get(toPlainId(booking?.customerId)), booking || {});

  return {
    _id: toPlainId(payment._id),
    transactionId: payment.transactionId || `TXN-${toPlainId(payment._id)}`,
    bookingId,
    bookingNumber: booking?.bookingNumber || bookingId || "Booking reference unavailable",
    customer,
    packageName: bookingSnapshot.name || booking?.packageName || "Catering package",
    paymentDate: payment.paidAt || payment.paymentDate || payment.createdAt || null,
    paymentMethod: payment.paymentMethod || payment.method || payment.gateway || payment.provider || "Not specified",
    amount: toAmount(payment.amount ?? payment.totalAmount ?? booking?.totalAmount),
    status: payment.status || "unpaid",
  };
}

function managerPaymentDateFilter(paymentDate) {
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

const MANAGER_BOOKING_PROJECTION = {
  customerId: 1,
  customerName: 1,
  customerEmail: 1,
  customer: 1,
  bookingNumber: 1,
  packageName: 1,
  packageCategory: 1,
  packageImage: 1,
  packageSnapshot: 1,
  eventType: 1,
  eventCategory: 1,
  occasion: 1,
  eventDate: 1,
  eventLocation: 1,
  venue: 1,
  location: 1,
  guestCount: 1,
  numberOfGuests: 1,
  totalAmount: 1,
  bookingStatus: 1,
  paymentStatus: 1,
  specialRequirements: 1,
  notes: 1,
  createdAt: 1,
  updatedAt: 1,
};

router.get("/bookings", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });

    const bookingsCollection = getCollection("bookings");
    const baseFilter = managerFilter(session.user.id);
    const filter = { ...baseFilter };
    const conditions = [];
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const bookingStatus = typeof req.query.bookingStatus === "string" ? req.query.bookingStatus.trim() : "";
    const eventDate = typeof req.query.eventDate === "string" ? req.query.eventDate.trim() : "";
    const requestedPage = toPositiveInteger(req.query.page, 1);
    const limit = Math.min(toPositiveInteger(req.query.limit, 12), 50);

    if (bookingStatus) {
      if (!BOOKING_STATUSES.has(bookingStatus)) return res.status(400).json({ message: "Invalid booking status filter." });
      filter.bookingStatus = bookingStatus;
    }

    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      const matchingCustomers = await getDB().collection("user").find(
        { $or: [{ name: expression }, { email: expression }] },
        { projection: { id: 1, _id: 1 } },
      ).toArray();
      const customerIds = matchingCustomers.flatMap((customer) => [customer.id, customer._id].filter(Boolean));
      conditions.push({
        $or: [
          { bookingNumber: expression },
          { packageName: expression },
          { "packageSnapshot.name": expression },
          { customerName: expression },
          { customerEmail: expression },
          ...(customerIds.length ? [{ customerId: { $in: customerIds } }] : []),
        ],
      });
    }

    if (eventDate) {
      const parsedDate = new Date(`${eventDate}T00:00:00.000Z`);
      if (Number.isNaN(parsedDate.getTime())) return res.status(400).json({ message: "Invalid event date filter." });
      const nextDate = new Date(parsedDate);
      nextDate.setUTCDate(nextDate.getUTCDate() + 1);
      conditions.push({
        $or: [
          { eventDate: { $gte: parsedDate, $lt: nextDate } },
          { eventDate: new RegExp(`^${escapeRegex(eventDate)}`) },
        ],
      });
    }

    if (conditions.length) filter.$and = conditions;

    const totalBookings = await bookingsCollection.countDocuments(filter);
    const totalPages = totalBookings ? Math.ceil(totalBookings / limit) : 0;
    const currentPage = totalPages ? Math.min(requestedPage, totalPages) : 1;
    const sort = MANAGER_BOOKING_SORTS[req.query.sort] || MANAGER_BOOKING_SORTS.newest;
    const [bookingDocuments, totalRequests, pendingRequests, acceptedRequests, rejectedRequests] = await Promise.all([
      bookingsCollection.find(filter, { projection: MANAGER_BOOKING_PROJECTION }).sort(sort).skip((currentPage - 1) * limit).limit(limit).toArray(),
      bookingsCollection.countDocuments(baseFilter),
      bookingsCollection.countDocuments({ ...baseFilter, bookingStatus: "pending" }),
      bookingsCollection.countDocuments({ ...baseFilter, bookingStatus: "confirmed" }),
      bookingsCollection.countDocuments({ ...baseFilter, bookingStatus: "rejected" }),
    ]);

    return res.status(200).json({
      data: await serializeManagerBookings(bookingDocuments),
      stats: { totalRequests, pendingRequests, acceptedRequests, rejectedRequests },
      totalBookings,
      currentPage,
      totalPages,
      limit,
      pagination: { totalBookings, currentPage, totalPages, limit },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/events", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });

    const bookingsCollection = getCollection("bookings");
    const baseFilter = {
      ...managerFilter(session.user.id),
      bookingStatus: { $in: [...MANAGER_EVENT_STATUSES] },
    };
    const filter = { ...baseFilter };
    const conditions = [];
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const eventDate = typeof req.query.eventDate === "string" ? req.query.eventDate.trim() : "";
    const requestedPage = toPositiveInteger(req.query.page, 1);
    const limit = Math.min(toPositiveInteger(req.query.limit, 10), 50);

    if (status) {
      if (!MANAGER_EVENT_STATUSES.has(status)) return res.status(400).json({ message: "Invalid event status filter." });
      filter.bookingStatus = status;
    }

    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      const matchingCustomers = await getDB().collection("user").find(
        { $or: [{ name: expression }, { email: expression }] },
        { projection: { id: 1, _id: 1 } },
      ).toArray();
      const customerIds = matchingCustomers.flatMap((customer) => [customer.id, customer._id].filter(Boolean));
      conditions.push({
        $or: [
          { bookingNumber: expression },
          { packageName: expression },
          { "packageSnapshot.name": expression },
          { customerName: expression },
          { customerEmail: expression },
          ...(customerIds.length ? [{ customerId: { $in: customerIds } }] : []),
        ],
      });
    }

    if (eventDate) {
      const parsedDate = new Date(`${eventDate}T00:00:00.000Z`);
      if (Number.isNaN(parsedDate.getTime())) return res.status(400).json({ message: "Invalid event date filter." });
      const nextDate = new Date(parsedDate);
      nextDate.setUTCDate(nextDate.getUTCDate() + 1);
      conditions.push({
        $or: [
          { eventDate: { $gte: parsedDate, $lt: nextDate } },
          { eventDate: new RegExp(`^${escapeRegex(eventDate)}`) },
        ],
      });
    }

    if (conditions.length) filter.$and = conditions;

    const totalEvents = await bookingsCollection.countDocuments(filter);
    const totalPages = totalEvents ? Math.ceil(totalEvents / limit) : 0;
    const currentPage = totalPages ? Math.min(requestedPage, totalPages) : 1;
    const [eventDocuments, upcomingEvents, preparationEvents, inProgressEvents, completedEvents] = await Promise.all([
      bookingsCollection.find(filter, { projection: MANAGER_BOOKING_PROJECTION })
        .sort({ eventDate: 1, createdAt: -1, _id: -1 })
        .skip((currentPage - 1) * limit)
        .limit(limit)
        .toArray(),
      bookingsCollection.countDocuments({ ...baseFilter, bookingStatus: "confirmed" }),
      bookingsCollection.countDocuments({ ...baseFilter, bookingStatus: "preparation" }),
      bookingsCollection.countDocuments({ ...baseFilter, bookingStatus: "in_progress" }),
      bookingsCollection.countDocuments({ ...baseFilter, bookingStatus: "completed" }),
    ]);

    return res.status(200).json({
      data: await serializeManagerBookings(eventDocuments),
      stats: { upcomingEvents, preparationEvents, inProgressEvents, completedEvents },
      totalEvents,
      currentPage,
      totalPages,
      limit,
      pagination: { totalEvents, currentPage, totalPages, limit },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/payments", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });

    const bookingsCollection = getCollection("bookings");
    const paymentsCollection = getCollection("payments");
    const bookingDocuments = await bookingsCollection.find(
      managerFilter(session.user.id),
      { projection: MANAGER_BOOKING_PROJECTION },
    ).toArray();
    const customerMap = await getCustomerMap(bookingDocuments);
    const paymentBookingIds = getPaymentBookingIds(bookingDocuments);
    const allPaymentDocuments = paymentBookingIds.length
      ? await paymentsCollection.find(
        { bookingId: { $in: paymentBookingIds } },
        { projection: managerPaymentProjection() },
      ).toArray()
      : [];
    const paymentStatusByBooking = buildPaymentStatusMap(allPaymentDocuments);
    const bookingMap = new Map(bookingDocuments.map((booking) => [toPlainId(booking._id), booking]));
    const stats = {
      totalRevenueReceived: allPaymentDocuments
        .filter((payment) => payment.status === "paid")
        .reduce((total, payment) => total + toAmount(payment.amount ?? payment.totalAmount ?? bookingMap.get(toPlainId(payment.bookingId))?.totalAmount), 0),
      successfulTransactions: allPaymentDocuments.filter((payment) => payment.status === "paid").length,
      pendingPayments: allPaymentDocuments.filter((payment) => payment.status === "pending").length,
      completedEventsAwaitingPayment: bookingDocuments.filter((booking) => {
        const status = paymentStatusByBooking.get(toPlainId(booking._id)) || booking.paymentStatus || "unpaid";
        return booking.bookingStatus === "completed" && !["paid", "refunded"].includes(status);
      }).length,
    };
    const requestedPage = toPositiveInteger(req.query.page, 1);
    const limit = Math.min(toPositiveInteger(req.query.limit, 10), 50);
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const paymentDate = typeof req.query.paymentDate === "string" ? req.query.paymentDate.trim() : "";
    const conditions = [];

    if (status) {
      if (!MANAGER_PAYMENT_STATUSES.has(status)) return res.status(400).json({ message: "Invalid payment status filter." });
      conditions.push({ status });
    }

    if (paymentDate) {
      const dateFilter = managerPaymentDateFilter(paymentDate);
      if (!dateFilter) return res.status(400).json({ message: "Invalid payment date filter." });
      conditions.push(dateFilter);
    }

    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      const matchingBookingIds = bookingDocuments
        .filter((booking) => expression.test(booking.bookingNumber || "")
          || expression.test(booking.packageName || "")
          || expression.test(booking.packageSnapshot?.name || "")
          || expression.test(booking.customerName || "")
          || expression.test(booking.customerEmail || "")
          || expression.test(serializeCustomer(customerMap.get(toPlainId(booking.customerId)), booking).name))
        .flatMap((booking) => {
          const bookingId = toPlainId(booking._id);
          return ObjectId.isValid(bookingId) ? [bookingId, new ObjectId(bookingId)] : [bookingId];
        });
      conditions.push({
        $or: [
          { transactionId: expression },
          { bookingId: { $in: matchingBookingIds } },
        ],
      });
    }

    const filter = paymentBookingIds.length ? { bookingId: { $in: paymentBookingIds } } : { bookingId: { $in: [] } };
    if (conditions.length) filter.$and = conditions;
    const totalPayments = paymentBookingIds.length ? await paymentsCollection.countDocuments(filter) : 0;
    const totalPages = totalPayments ? Math.ceil(totalPayments / limit) : 0;
    const currentPage = totalPages ? Math.min(requestedPage, totalPages) : 1;
    const paymentDocuments = totalPayments
      ? await paymentsCollection.find(filter, { projection: managerPaymentProjection() })
        .sort(MANAGER_PAYMENT_SORTS[req.query.sort] || MANAGER_PAYMENT_SORTS.newest)
        .skip((currentPage - 1) * limit)
        .limit(limit)
        .toArray()
      : [];
    const awaitingPaymentEvents = bookingDocuments
      .filter((booking) => {
        const bookingPaymentStatus = paymentStatusByBooking.get(toPlainId(booking._id)) || booking.paymentStatus || "unpaid";
        return booking.bookingStatus === "completed" && !["paid", "refunded"].includes(bookingPaymentStatus);
      })
      .sort((a, b) => new Date(a.eventDate || 0).getTime() - new Date(b.eventDate || 0).getTime())
      .map((booking) => serializeBooking(booking, paymentStatusByBooking, customerMap));

    return res.status(200).json({
      data: paymentDocuments.map((payment) => serializeManagerPayment(payment, bookingMap.get(toPlainId(payment.bookingId)), customerMap)),
      awaitingPaymentEvents,
      stats,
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

router.patch("/bookings/:id/status", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });

    const bookingId = ObjectId.isValid(req.params.id) ? new ObjectId(req.params.id) : null;
    const nextStatus = typeof req.body?.bookingStatus === "string" ? req.body.bookingStatus.trim() : "";
    if (!bookingId) return res.status(400).json({ message: "Invalid booking ID." });
    if (!BOOKING_STATUSES.has(nextStatus)) return res.status(400).json({ message: "Invalid booking status." });

    const bookingsCollection = getCollection("bookings");
    const booking = await bookingsCollection.findOne(
      { ...managerFilter(session.user.id), _id: bookingId },
      { projection: { bookingStatus: 1 } },
    );
    if (!booking) return res.status(404).json({ message: "Booking request not found." });
    if (booking.bookingStatus === nextStatus) return res.status(409).json({ message: "The booking is already in this status." });

    const allowedStatuses = MANAGER_BOOKING_TRANSITIONS[booking.bookingStatus] || new Set();
    if (!allowedStatuses.has(nextStatus)) {
      return res.status(409).json({ message: `A ${booking.bookingStatus || "unknown"} booking cannot be changed to ${nextStatus}.` });
    }

    const result = await bookingsCollection.updateOne(
      { ...managerFilter(session.user.id), _id: bookingId, bookingStatus: booking.bookingStatus },
      { $set: { bookingStatus: nextStatus, updatedAt: new Date() } },
    );
    if (!result.modifiedCount) return res.status(409).json({ message: "The booking changed before your update completed. Refresh and try again." });

    return res.status(200).json({ message: `Booking ${nextStatus} successfully.`, data: { _id: bookingId.toString(), bookingStatus: nextStatus } });
  } catch (error) {
    return next(error);
  }
});

router.get("/profile", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });

    const profile = await getCollection("managerProfiles").findOne(getManagerProfileQuery(session.user.id));
    return res.status(200).json({ data: serializeManagerBusinessProfile(session, profile) });
  } catch (error) {
    return next(error);
  }
});

router.patch("/profile", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });

    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    if (Object.prototype.hasOwnProperty.call(body, "role") || Object.prototype.hasOwnProperty.call(body, "email")) {
      throw createManagerProfileError(400, "Role and email cannot be changed from the manager profile.");
    }

    const profileInput = validateManagerBusinessProfile(body);
    const managerProfileCollection = getCollection("managerProfiles");
    const existingProfile = await managerProfileCollection.findOne(getManagerProfileQuery(session.user.id));
    const now = new Date();
    const profileUpdate = {
      businessName: profileInput.businessName,
      businessCategory: profileInput.businessCategory,
      businessDescription: profileInput.businessDescription,
      businessAddress: profileInput.businessAddress,
      ...(profileInput.contactPhone === undefined ? {} : { contactPhone: profileInput.contactPhone }),
      ...(profileInput.managerPhone === undefined ? {} : { managerPhone: profileInput.managerPhone }),
      ...(profileInput.businessImage === undefined ? {} : { businessImage: profileInput.businessImage }),
      updatedAt: now,
    };

    if (existingProfile) {
      await managerProfileCollection.updateOne({ _id: existingProfile._id }, { $set: profileUpdate });
    } else {
      await managerProfileCollection.insertOne({
        userId: session.user.id,
        ...profileUpdate,
        createdAt: now,
      });
    }

    const userUpdate = {
      ...(profileInput.managerName === undefined ? {} : { name: profileInput.managerName }),
      ...(profileInput.managerPhone === undefined ? {} : { phone: profileInput.managerPhone }),
    };
    if (Object.keys(userUpdate).length > 0) {
      await getAuth().api.updateUser({ headers: req.headers, body: userUpdate });
    }

    const refreshedSession = await getAuth().api.getSession({ headers: req.headers });
    const updatedProfile = await managerProfileCollection.findOne(getManagerProfileQuery(session.user.id));
    return res.status(200).json({
      message: "Business profile updated successfully.",
      data: serializeManagerBusinessProfile(refreshedSession || session, updatedProfile),
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/packages", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });

    const packagesCollection = getCollection("packages");
    const categoriesCollection = getCollection("categories");
    const filter = managerFilter(session.user.id);
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const categoryName = typeof req.query.category === "string" ? req.query.category.trim() : "";
    const availability = typeof req.query.availability === "string" ? req.query.availability : "all";
    const requestedPage = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
    const requestedLimit = Math.max(Number.parseInt(req.query.limit, 10) || 12, 1);
    const limit = Math.min(requestedLimit, 50);

    if (search) {
      const expression = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [{ name: expression }, { description: expression }, { "menuItems.name": expression }];
    }

    if (availability === "active") filter.isActive = { $ne: false };
    if (availability === "inactive") filter.isActive = false;

    if (categoryName && categoryName !== "All categories") {
      const category = await categoriesCollection.findOne({
        name: new RegExp(`^${categoryName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
        isActive: { $ne: false },
      }, { projection: { _id: 1 } });

      if (!category) {
        return res.status(200).json({ data: [], totalPackages: 0, currentPage: 1, totalPages: 0, limit, pagination: { totalPackages: 0, currentPage: 1, totalPages: 0, limit } });
      }

      filter.categoryId = category._id;
    }

    const sort = PACKAGE_SORTS[req.query.sort] || PACKAGE_SORTS.default;
    const totalPackages = await packagesCollection.countDocuments(filter);
    const totalPages = totalPackages === 0 ? 0 : Math.ceil(totalPackages / limit);
    const currentPage = totalPages === 0 ? 1 : Math.min(requestedPage, totalPages);
    const [packageDocuments, categories] = await Promise.all([
      packagesCollection.find(filter, { projection: MANAGER_PACKAGE_PROJECTION }).sort(sort).skip((currentPage - 1) * limit).limit(limit).toArray(),
      categoriesCollection.find({ isActive: { $ne: false } }, { projection: { name: 1 } }).toArray(),
    ]);
    const categoryMap = new Map(categories.map((category) => [toPlainId(category._id), category.name]));

    return res.status(200).json({
      data: packageDocuments.map((packageDocument) => serializeManagerPackage(packageDocument, categoryMap.get(toPlainId(packageDocument.categoryId)))),
      totalPackages,
      currentPage,
      totalPages,
      limit,
      pagination: { totalPackages, currentPage, totalPages, limit },
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/packages", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });

    const validation = validatePackageInput(req.body);
    if (validation.error) return res.status(400).json({ message: validation.error });

    const category = await getActiveCategory(req.body.categoryId);
    if (!category) return res.status(400).json({ message: "The selected category is not available." });

    const now = new Date();
    const packageDocument = {
      ...validation.value,
      managerId: session.user.id,
      isActive: validation.value.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };
    const result = await getCollection("packages").insertOne(packageDocument);

    return res.status(201).json({ data: serializeManagerPackage({ ...packageDocument, _id: result.insertedId }, category.name) });
  } catch (error) {
    return next(error);
  }
});

router.patch("/packages/:id", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });

    const validation = validatePackageInput(req.body);
    if (validation.error) return res.status(400).json({ message: validation.error });

    const category = await getActiveCategory(req.body.categoryId);
    if (!category) return res.status(400).json({ message: "The selected category is not available." });

    const update = await getCollection("packages").updateOne(
      { ...managerFilter(session.user.id), ...packageIdQuery(req.params.id) },
      { $set: { ...validation.value, updatedAt: new Date() } },
    );
    if (!update.matchedCount) return res.status(404).json({ message: "Package not found." });

    const updatedPackage = await getCollection("packages").findOne(packageIdQuery(req.params.id), { projection: MANAGER_PACKAGE_PROJECTION });
    return res.status(200).json({ data: serializeManagerPackage(updatedPackage, category.name) });
  } catch (error) {
    return next(error);
  }
});

router.patch("/packages/:id/status", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });
    if (typeof req.body?.isActive !== "boolean") return res.status(400).json({ message: "isActive must be a boolean." });

    const update = await getCollection("packages").updateOne(
      { ...managerFilter(session.user.id), ...packageIdQuery(req.params.id) },
      { $set: { isActive: req.body.isActive, updatedAt: new Date() } },
    );
    if (!update.matchedCount) return res.status(404).json({ message: "Package not found." });

    return res.status(200).json({ message: `Package ${req.body.isActive ? "activated" : "set inactive"} successfully.` });
  } catch (error) {
    return next(error);
  }
});

router.get("/dashboard", async (req, res, next) => {
  try {
    const { session, error } = await getManagerSession(req);
    if (error) return res.status(error.status).json({ message: error.message });

    const bookingsCollection = getCollection("bookings");
    const paymentsCollection = getCollection("payments");
    const packagesCollection = getCollection("packages");
    const [managerProfile, totalPackages, bookingDocuments] = await Promise.all([
      getCollection("managerProfiles").findOne(
        getManagerProfileQuery(session.user.id),
        { projection: { name: 1, businessName: 1, companyName: 1, image: 1, logo: 1, contactEmail: 1, email: 1 } },
      ),
      packagesCollection.countDocuments({ ...managerFilter(session.user.id), isActive: { $ne: false } }),
      bookingsCollection.find(
        managerFilter(session.user.id),
        {
          projection: {
            customerId: 1,
            customerName: 1,
            customerEmail: 1,
            customer: 1,
            bookingNumber: 1,
            packageName: 1,
            packageImage: 1,
            packageSnapshot: 1,
            eventDate: 1,
            eventLocation: 1,
            venue: 1,
            location: 1,
            guestCount: 1,
            numberOfGuests: 1,
            totalAmount: 1,
            bookingStatus: 1,
            paymentStatus: 1,
            createdAt: 1,
          },
        },
      ).sort({ createdAt: -1, _id: -1 }).toArray(),
    ]);

    const customerMap = await getCustomerMap(bookingDocuments);
    const paymentBookingIds = getPaymentBookingIds(bookingDocuments);
    const paymentDocuments = paymentBookingIds.length
      ? await paymentsCollection.find(
        { bookingId: { $in: paymentBookingIds } },
        { projection: { bookingId: 1, status: 1 } },
      ).toArray()
      : [];
    const paymentStatusByBooking = buildPaymentStatusMap(paymentDocuments);
    const serializedBookings = bookingDocuments.map((booking) => serializeBooking(booking, paymentStatusByBooking, customerMap));

    const paidBookings = serializedBookings.filter((booking) => booking.paymentStatus === "paid");
    const awaitingPaymentBookings = serializedBookings.filter(
      (booking) => booking.bookingStatus === "completed" && !["paid", "refunded"].includes(booking.paymentStatus),
    );
    const paidBookingIds = new Set(paidBookings.map((booking) => booking._id));
    const verifiedPaymentCount = paymentDocuments.filter((payment) => payment.status === "paid")
      .filter((payment) => paidBookingIds.has(toPlainId(payment.bookingId))).length || paidBookings.length;
    const totalRevenueReceived = paidBookings.reduce((total, booking) => total + booking.totalAmount, 0);
    const pendingCustomerPayments = awaitingPaymentBookings.reduce((total, booking) => total + booking.totalAmount, 0);
    const now = Date.now();
    const upcomingEvents = serializedBookings
      .filter((booking) => {
        const eventTimestamp = new Date(booking.eventDate || "").getTime();
        return UPCOMING_STATUSES.has(booking.bookingStatus) && Number.isFinite(eventTimestamp) && eventTimestamp >= now;
      })
      .sort((a, b) => new Date(a.eventDate || 0).getTime() - new Date(b.eventDate || 0).getTime())
      .slice(0, 5);

    return res.status(200).json({
      data: {
        user: serializeManagerProfile(session, managerProfile),
        stats: {
          totalPackages,
          totalBookingRequests: serializedBookings.length,
          confirmedBookings: serializedBookings.filter((booking) => booking.bookingStatus === "confirmed").length,
          completedEvents: serializedBookings.filter((booking) => booking.bookingStatus === "completed").length,
          totalRevenueReceived,
          completedAwaitingPayment: awaitingPaymentBookings.length,
        },
        revenue: {
          totalRevenueReceived,
          successfulTransactions: verifiedPaymentCount,
          pendingCustomerPayments,
          pendingCustomerPaymentCount: awaitingPaymentBookings.length,
        },
        recentBookingRequests: serializedBookings.slice(0, 5),
        upcomingEvents,
      },
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
