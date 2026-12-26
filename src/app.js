import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { getAuthHandler } from "./config/auth.js";
import catalogRouter from "./routes/catalog.js";
import customerDashboardRouter from "./routes/customer-dashboard.js";
import customerBookingCreateRouter from "./routes/customer-booking-create.js";
import customerPaymentsRouter from "./routes/customer-payments.js";
import customerProfileRouter from "./routes/customer-profile.js";
import customerPaymentActionsRouter from "./routes/customer-payment-actions.js";
import customerReviewsRouter from "./routes/customer-reviews.js";
import uploadsRouter from "./routes/uploads.js";
import managerDashboardRouter from "./routes/manager-dashboard.js";
import adminDashboardRouter from "./routes/admin-dashboard.js";
import adminManagersRouter from "./routes/admin-managers.js";
import adminCustomersRouter from "./routes/admin-customers.js";
import adminPackagesRouter from "./routes/admin-packages.js";
import adminCategoriesRouter from "./routes/admin-categories.js";
import adminBookingsRouter from "./routes/admin-bookings.js";

const app = express();

app.use(cors({ origin: env.clientUrl, credentials: true }));

app.all("/api/auth/*splat", async (req, res, next) => {
  try {
    await getAuthHandler()(req, res);
  } catch (error) {
    next(error);
  }
});

app.use(express.json());

app.get("/", (req, res) => {
  res.status(200).json({ message: "Welcome to the Caterza API." });
});

app.get("/api/health", (req, res) => {
  res.status(200).json({ status: "ok" });
});

app.use("/api", catalogRouter);
app.use("/api/customer", customerDashboardRouter);
app.use("/api/customer", customerBookingCreateRouter);
app.use("/api/customer", customerPaymentsRouter);
app.use("/api/customer", customerProfileRouter);
app.use("/api/customer", customerPaymentActionsRouter);
app.use("/api/customer", customerReviewsRouter);
app.use("/api/uploads", uploadsRouter);
app.use("/api/manager", managerDashboardRouter);
app.use("/api/admin", adminDashboardRouter);
app.use("/api/admin", adminManagersRouter);
app.use("/api/admin", adminCustomersRouter);
app.use("/api/admin", adminPackagesRouter);
app.use("/api/admin", adminCategoriesRouter);
app.use("/api/admin", adminBookingsRouter);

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
