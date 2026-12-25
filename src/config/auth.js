import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { betterAuth } from "better-auth";
import { toNodeHandler } from "better-auth/node";
import { env } from "./env.js";
import { getDB } from "./db.js";

let auth;
let authHandler;

export function initializeAuth() {
  if (auth) {
    return auth;
  }

  auth = betterAuth({
    database: mongodbAdapter(getDB(), { transaction: false }),
    baseURL: env.betterAuthUrl,
    secret: env.betterAuthSecret,
    trustedOrigins: [env.clientUrl],
    socialProviders: env.googleClientId && env.googleClientSecret
      ? {
        google: {
          clientId: env.googleClientId,
          clientSecret: env.googleClientSecret,
        },
      }
      : {},
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: false,
    },
    user: {
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "customer",
          input: false,
        },
        phone: {
          type: "string",
          required: false,
          defaultValue: "",
          input: true,
        },
        area: {
          type: "string",
          required: false,
          defaultValue: "",
          input: true,
        },
        bio: {
          type: "string",
          required: false,
          defaultValue: "",
          input: true,
        },
      },
    },
  });

  authHandler = toNodeHandler(auth);
  return auth;
}

export function getAuthHandler() {
  if (!authHandler) {
    throw new Error("Better Auth has not been initialized.");
  }

  return authHandler;
}

export function getAuth() {
  if (!auth) {
    throw new Error("Better Auth has not been initialized.");
  }

  return auth;
}
