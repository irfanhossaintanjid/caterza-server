import express from "express";
import multer from "multer";
import path from "node:path";
import { env } from "../config/env.js";
import { getAuth } from "../config/auth.js";

const router = express.Router();
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 10;
const rateLimitStore = new Map();
const acceptedImageTypes = new Map([
  ["image/jpeg", new Set([".jpg", ".jpeg"])],
  ["image/png", new Set([".png"])],
  ["image/webp", new Set([".webp"])],
]);

function createUploadError(statusCode, message, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function getClientKey(req) {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function imageUploadRateLimit(req, res, next) {
  const now = Date.now();
  for (const [key, entry] of rateLimitStore) {
    if (now >= entry.resetAt) rateLimitStore.delete(key);
  }

  const clientKey = getClientKey(req);
  const existing = rateLimitStore.get(clientKey);

  if (!existing || now >= existing.resetAt) {
    rateLimitStore.set(clientKey, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return next();
  }

  if (existing.count >= RATE_LIMIT_MAX_REQUESTS) {
    res.setHeader("Retry-After", Math.ceil((existing.resetAt - now) / 1000));
    return res.status(429).json({ message: "Too many image uploads. Please try again later." });
  }

  existing.count += 1;
  return next();
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: 1 },
  fileFilter: (req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    const acceptedExtensions = acceptedImageTypes.get(file.mimetype);

    if (!acceptedExtensions || !acceptedExtensions.has(extension)) {
      callback(createUploadError(400, "Only JPG, JPEG, PNG, and WEBP images are allowed.", "UNSUPPORTED_IMAGE_TYPE"));
      return;
    }

    callback(null, true);
  },
});

function runMultipartUpload(req, res, next) {
  upload.single("image")(req, res, (error) => {
    if (error) {
      next(error);
      return;
    }

    next();
  });
}

async function uploadToImgBB(file, imageLabel) {
  if (!env.imgbbApiKey) {
    throw createUploadError(503, `${imageLabel} uploads are not configured yet.`, "IMGBB_NOT_CONFIGURED");
  }

  const formData = new URLSearchParams();
  formData.set("key", env.imgbbApiKey);
  formData.set("image", file.buffer.toString("base64"));

  let response;
  try {
    response = await fetch("https://api.imgbb.com/1/upload", {
      method: "POST",
      body: formData,
    });
  } catch {
    throw createUploadError(502, "The image hosting service is unavailable. Please try again.", "IMGBB_UNAVAILABLE");
  }

  const payload = await response.json().catch(() => null);
  const imageUrl = payload?.data?.url;

  if (!response.ok || payload?.success !== true || typeof imageUrl !== "string" || imageUrl.length === 0) {
    throw createUploadError(502, `The ${imageLabel.toLowerCase()} could not be uploaded. Please try again.`, "IMGBB_UPLOAD_FAILED");
  }

  return imageUrl;
}

router.post("/profile-image", imageUploadRateLimit, runMultipartUpload, async (req, res, next) => {
  try {
    if (!req.file) {
      throw createUploadError(400, "Select a JPG, JPEG, PNG, or WEBP image first.", "IMAGE_REQUIRED");
    }

    const imageUrl = await uploadToImgBB(req.file, "Profile image");
    return res.status(200).json({
      success: true,
      message: "Profile image uploaded successfully.",
      data: { imageUrl },
    });
  } catch (error) {
    return next(error);
  }
});

async function requireManager(req, res, next) {
  try {
    const session = await getAuth().api.getSession({ headers: req.headers });
    if (!session?.user) return res.status(401).json({ message: "You must be signed in to upload a package image." });
    if ((session.user.role || "customer").toLowerCase() !== "manager") {
      return res.status(403).json({ message: "Only manager accounts can upload package images." });
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

router.post("/package-image", imageUploadRateLimit, requireManager, runMultipartUpload, async (req, res, next) => {
  try {
    if (!req.file) {
      throw createUploadError(400, "Select a JPG, JPEG, PNG, or WEBP image first.", "IMAGE_REQUIRED");
    }

    const imageUrl = await uploadToImgBB(req.file, "Package image");
    return res.status(200).json({
      success: true,
      message: "Package image uploaded successfully.",
      data: { imageUrl },
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/manager-profile-image", imageUploadRateLimit, requireManager, runMultipartUpload, async (req, res, next) => {
  try {
    if (!req.file) {
      throw createUploadError(400, "Select a JPG, JPEG, PNG, or WEBP image first.", "IMAGE_REQUIRED");
    }

    const imageUrl = await uploadToImgBB(req.file, "Business image");
    return res.status(200).json({
      success: true,
      message: "Business image uploaded successfully.",
      data: { imageUrl },
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
