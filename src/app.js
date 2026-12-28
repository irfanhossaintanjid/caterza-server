import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { getAuthHandler } from "./config/auth.js";
import catalogRouter from "./routes/catalog.js";
import chatRouter from "./routes/chat.js";
import publicReviewsRouter from "./routes/public-reviews.js";
import customerNotificationsRouter from "./routes/customer-notifications.js";
import customerDashboardRouter from "./routes/customer-dashboard.js";
import customerBookingCreateRouter from "./routes/customer-booking-create.js";
import customerPaymentsRouter from "./routes/customer-payments.js";
import customerProfileRouter from "./routes/customer-profile.js";
import customerPaymentActionsRouter from "./routes/customer-payment-actions.js";
import customerReviewsRouter from "./routes/customer-reviews.js";
import customerWishlistRouter from "./routes/customer-wishlist.js";
import stripeWebhookRouter from "./routes/stripe-webhook.js";
import uploadsRouter from "./routes/uploads.js";
import managerDashboardRouter from "./routes/manager-dashboard.js";
import adminDashboardRouter from "./routes/admin-dashboard.js";
import adminManagersRouter from "./routes/admin-managers.js";
import adminCustomersRouter from "./routes/admin-customers.js";
import adminPackagesRouter from "./routes/admin-packages.js";
import adminCategoriesRouter from "./routes/admin-categories.js";
import adminBookingsRouter from "./routes/admin-bookings.js";
import adminTransactionsRouter from "./routes/admin-transactions.js";
import { verifyAdmin, verifyCustomer, verifyManager } from "./middleware/auth.js";
import { databaseMiddleware } from "./middleware/databaseMiddleware.js";

const app = express();

app.set("trust proxy", 1);

const allowedClientOrigins = new Set([env.clientUrl]);

if (env.nodeEnv !== "production") {
  allowedClientOrigins.add("http://localhost:3000");
  allowedClientOrigins.add("http://127.0.0.1:3000");
}

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedClientOrigins.has(origin)) {
      return callback(null, true);
    }

    return callback(new Error("Origin is not allowed by Caterza CORS policy."));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
  optionsSuccessStatus: 204,
}));

app.get("/", (req, res) => {
  res.status(200).json({ message: "Welcome to the Caterza API." });
});

app.get("/api/health", (req, res) => {
  res.status(200).json({ status: "ok" });
});

app.use(databaseMiddleware);

app.all("/api/auth/*splat", async (req, res, next) => {
  try {
    await getAuthHandler()(req, res);
  } catch (error) {
    next(error);
  }
});

// Mount Stripe webhook before express.json() so signature verification receives raw bytes.
app.use("/api/webhooks", stripeWebhookRouter);

app.use(express.json());

app.use("/api", catalogRouter);
app.use("/api/chat", chatRouter);
app.use("/api", publicReviewsRouter);
app.use("/api/customer", verifyCustomer, customerDashboardRouter);
app.use("/api/customer", verifyCustomer, customerNotificationsRouter);
app.use("/api/customer", verifyCustomer, customerBookingCreateRouter);
app.use("/api/customer", verifyCustomer, customerPaymentsRouter);
app.use("/api/customer", verifyCustomer, customerProfileRouter);
app.use("/api/customer", verifyCustomer, customerPaymentActionsRouter);
app.use("/api/customer", verifyCustomer, customerReviewsRouter);
app.use("/api/customer", verifyCustomer, customerWishlistRouter);
app.use("/api/uploads", uploadsRouter);
app.use("/api/manager", verifyManager, managerDashboardRouter);
app.use("/api/admin", verifyAdmin, adminDashboardRouter);
app.use("/api/admin", verifyAdmin, adminManagersRouter);
app.use("/api/admin", verifyAdmin, adminCustomersRouter);
app.use("/api/admin", verifyAdmin, adminPackagesRouter);
app.use("/api/admin", verifyAdmin, adminCategoriesRouter);
app.use("/api/admin", verifyAdmin, adminBookingsRouter);
app.use("/api/admin", verifyAdmin, adminTransactionsRouter);

app.use((req, res) => {
  res.status(404).json({ message: "Route not found." });
});

app.use((error, req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  console.error("Unhandled application error:", error);

  const uploadStatus = error.code === "LIMIT_FILE_SIZE" ? 400 : undefined;
  const statusCode = uploadStatus || (Number.isInteger(error.statusCode)
    ? error.statusCode
    : Number.isInteger(error.status)
      ? error.status
      : 500);
  const publicErrorCodes = new Set(["IMGBB_NOT_CONFIGURED", "IMGBB_UNAVAILABLE", "IMGBB_UPLOAD_FAILED"]);

  res.status(statusCode).json({
    message: statusCode >= 500 && !publicErrorCodes.has(error.code) ? "Internal server error." : error.message,
  });
});

export default app;
