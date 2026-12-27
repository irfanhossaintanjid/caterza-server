import { connectDB } from "../config/db.js";
import { initializeAuth } from "../config/auth.js";
import { initializeIndexes } from "../config/indexes.js";

let initializationPromise;

export async function ensureServerReady() {
  if (!initializationPromise) {
    initializationPromise = (async () => {
      await connectDB();
      initializeAuth();
      await initializeIndexes();
    })().catch((error) => {
      initializationPromise = undefined;
      throw error;
    });
  }

  return initializationPromise;
}

export async function databaseMiddleware(req, res, next) {
  try {
    await ensureServerReady();
    return next();
  } catch (error) {
    console.error("Database initialization error:", error);
    return res.status(500).json({
      message: "Database connection failed.",
    });
  }
}
