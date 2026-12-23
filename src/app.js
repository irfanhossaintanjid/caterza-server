import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import catalogRouter from "./routes/catalog.js";

const app = express();

app.use(cors({ origin: env.clientUrl }));
app.use(express.json());

app.get("/", (req, res) => {
  res.status(200).json({ message: "Welcome to the Caterza API." });
});

app.get("/api/health", (req, res) => {
  res.status(200).json({ status: "ok" });
});

app.use("/api", catalogRouter);

app.use((req, res) => {
  res.status(404).json({ message: "Route not found." });
});

app.use((error, req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  console.error("Unhandled application error:", error);

  const statusCode = Number.isInteger(error.statusCode)
    ? error.statusCode
    : Number.isInteger(error.status)
      ? error.status
      : 500;

  res.status(statusCode).json({
    message: statusCode >= 500 ? "Internal server error." : error.message,
  });
});

export default app;
