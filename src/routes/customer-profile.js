import express from "express";
import { getAuth } from "../config/auth.js";

const router = express.Router();
const MAX_NAME_LENGTH = 100;
const MAX_PHONE_LENGTH = 30;
const MAX_AREA_LENGTH = 120;
const MAX_BIO_LENGTH = 300;
const MAX_IMAGE_URL_LENGTH = 2048;

function createProfileError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function getSignedInUser(req) {
  const session = await getAuth().api.getSession({ headers: req.headers });

  if (!session?.user) {
    throw createProfileError(401, "You must be signed in to view your profile.");
  }

  return session.user;
}

function serializeProfile(user) {
  return {
    id: user.id,
    name: user.name || "",
    email: user.email || "",
    image: user.image || null,
    role: user.role || "customer",
    phone: user.phone || "",
    area: user.area || "",
    bio: user.bio || "",
  };
}

function readOptionalText(body, field, maxLength, label) {
  if (body[field] === undefined) return undefined;
  if (typeof body[field] !== "string") {
    throw createProfileError(400, `${label} must be text.`);
  }

  const value = body[field].trim();
  if (value.length > maxLength) {
    throw createProfileError(400, `${label} must be ${maxLength} characters or fewer.`);
  }

  return value;
}

function readName(body) {
  if (typeof body.name !== "string") {
    throw createProfileError(400, "Full name is required.");
  }

  const name = body.name.trim();
  if (name.length < 2 || name.length > MAX_NAME_LENGTH) {
    throw createProfileError(400, `Full name must be between 2 and ${MAX_NAME_LENGTH} characters.`);
  }

  return name;
}

function readImage(body) {
  if (body.image === undefined) return undefined;
  if (body.image === null || body.image === "") return null;
  if (typeof body.image !== "string" || body.image.length > MAX_IMAGE_URL_LENGTH) {
    throw createProfileError(400, "Profile image URL is invalid.");
  }

  let imageUrl;
  try {
    imageUrl = new URL(body.image);
  } catch {
    throw createProfileError(400, "Profile image URL is invalid.");
  }

  if (!["http:", "https:"].includes(imageUrl.protocol)) {
    throw createProfileError(400, "Profile image URL is invalid.");
  }

  return body.image;
}

router.get("/profile", async (req, res, next) => {
  try {
    const user = await getSignedInUser(req);
    return res.status(200).json({ data: serializeProfile(user) });
  } catch (error) {
    return next(error);
  }
});

router.patch("/profile", async (req, res, next) => {
  try {
    const currentUser = await getSignedInUser(req);
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};

    if (Object.prototype.hasOwnProperty.call(body, "role") || Object.prototype.hasOwnProperty.call(body, "email")) {
      throw createProfileError(400, "Role and email cannot be changed from your profile.");
    }

    const updateData = {
      name: readName(body),
      phone: readOptionalText(body, "phone", MAX_PHONE_LENGTH, "Phone number"),
      area: readOptionalText(body, "area", MAX_AREA_LENGTH, "Area"),
      bio: readOptionalText(body, "bio", MAX_BIO_LENGTH, "Bio"),
      image: readImage(body),
    };

    Object.keys(updateData).forEach((key) => {
      if (updateData[key] === undefined) delete updateData[key];
    });

    await getAuth().api.updateUser({
      headers: req.headers,
      body: updateData,
    });

    const refreshedSession = await getAuth().api.getSession({ headers: req.headers });
    const updatedUser = refreshedSession?.user || { ...currentUser, ...updateData };
    return res.status(200).json({ message: "Profile updated successfully.", data: serializeProfile(updatedUser) });
  } catch (error) {
    return next(error);
  }
});

export default router;
