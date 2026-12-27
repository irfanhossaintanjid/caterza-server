import { ObjectId } from "mongodb";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { env } from "../config/env.js";
import { getCollection } from "../config/collections.js";

const ROLES = new Set(["admin", "manager", "customer"]);
const jwks = createRemoteJWKSet(new URL(env.betterAuthJwksUrl));

function createAuthError(statusCode, message, code = "AUTHENTICATION_FAILED") {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

export function userIdentityQuery(userId) {
  const plainId = toPlainId(userId);
  const identifiers = [{ id: plainId }, { _id: plainId }];

  if (ObjectId.isValid(plainId)) {
    identifiers.push({ _id: new ObjectId(plainId) });
  }

  return { $or: identifiers };
}

function isJwksUnavailable(error) {
  if (error?.code === "ERR_JWKS_TIMEOUT" || error?.code === "ERR_JWKS_INVALID") return true;

  // A malformed, expired, or wrongly signed token must stay a 401. Only classify
  // errors that indicate the verification service itself could not be reached.
  return error instanceof TypeError && /fetch|network|connect|timeout/i.test(error.message || "");
}

async function resolveCurrentUser(payload) {
  const subject = typeof payload?.sub === "string" ? payload.sub.trim() : "";
  if (!subject) {
    throw createAuthError(401, "The authentication token does not identify a user.", "INVALID_TOKEN_SUBJECT");
  }

  const user = await getCollection("user").findOne(userIdentityQuery(subject), {
    projection: {
      id: 1,
      _id: 1,
      name: 1,
      email: 1,
      image: 1,
      role: 1,
      phone: 1,
      area: 1,
      bio: 1,
      isActive: 1,
    },
  });

  if (!user) {
    throw createAuthError(401, "Your account could not be found.", "ACCOUNT_NOT_FOUND");
  }

  if (user.isActive === false) {
    throw createAuthError(403, "Your account has been deactivated.", "ACCOUNT_DEACTIVATED");
  }

  const role = typeof user.role === "string" && user.role.trim()
    ? user.role.trim().toLowerCase()
    : "customer";

  if (!ROLES.has(role)) {
    throw createAuthError(403, "Your account does not have a valid application role.", "INVALID_ACCOUNT_ROLE");
  }

  return {
    id: toPlainId(user.id || user._id) || subject,
    name: user.name || "",
    email: user.email || "",
    image: user.image || null,
    role,
    phone: user.phone || "",
    area: user.area || "",
    bio: user.bio || "",
  };
}

export async function authenticateRequest(req) {
  if (req.user && req.authPayload) {
    return req.user;
  }

  const authorization = req.get("authorization");
  if (typeof authorization !== "string" || !/^Bearer\s+\S+$/i.test(authorization.trim())) {
    throw createAuthError(401, "Authentication is required. Send a valid Bearer token.", "MISSING_BEARER_TOKEN");
  }

  const token = authorization.trim().replace(/^Bearer\s+/i, "");
  let payload;

  try {
    ({ payload } = await jwtVerify(token, jwks, {
      issuer: env.betterAuthUrl,
      audience: env.betterAuthUrl,
    }));
  } catch (error) {
    if (isJwksUnavailable(error)) {
      throw createAuthError(503, "Authentication verification is temporarily unavailable.", "JWKS_UNAVAILABLE");
    }

    throw createAuthError(401, "The authentication token is invalid or expired.", "INVALID_BEARER_TOKEN");
  }

  const user = await resolveCurrentUser(payload);
  req.authPayload = payload;
  req.user = user;
  req.authSession = { user };
  return user;
}

export async function verifyToken(req, res, next) {
  try {
    await authenticateRequest(req);
    return next();
  } catch (error) {
    return next(error);
  }
}

export function requireRole(...allowedRoles) {
  const roles = new Set(allowedRoles.map((role) => role.toLowerCase()));

  return async (req, res, next) => {
    try {
      const user = await authenticateRequest(req);
      if (!roles.has(user.role)) {
        return res.status(403).json({ message: "You do not have permission to access this resource." });
      }

      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export async function requireManager(req, res, next) {
  try {
    const user = await authenticateRequest(req);
    if (user.role !== "manager") {
      return res.status(403).json({ message: "Only manager accounts can access this resource." });
    }

    const managerIdentifiers = [user.id];
    if (ObjectId.isValid(user.id)) managerIdentifiers.push(new ObjectId(user.id));
    const managerProfile = await getCollection("managerProfiles").findOne(
      { $or: [{ userId: { $in: managerIdentifiers } }, { _id: { $in: managerIdentifiers } }] },
      { projection: { isActive: 1 } },
    );

    if (managerProfile?.isActive === false) {
      return res.status(403).json({ message: "This manager account has been deactivated by an administrator." });
    }

    return next();
  } catch (error) {
    return next(error);
  }
}

export function getTrustedSession(req) {
  if (!req.authSession?.user) {
    throw createAuthError(401, "Authentication is required.", "MISSING_AUTH_CONTEXT");
  }

  return req.authSession;
}

// Named aliases keep role protection readable at route registration sites while
// reusing the same verified-token and live-role implementation.
export const verifyAdmin = requireRole("admin");
export const verifyCustomer = requireRole("customer");
export const verifyManager = requireManager;
