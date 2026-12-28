import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { betterAuth } from "better-auth";
import { toNodeHandler } from "better-auth/node";
import { jwt } from "better-auth/plugins";
import { env } from "./env.js";
import { getDB } from "./db.js";

let auth;
let authHandler;

export function initializeAuth() {
  if (auth) {
    return auth;
  }

  const isHttps = env.betterAuthUrl.startsWith("https://");
  const isCrossOrigin = env.clientUrl !== env.betterAuthUrl;
  const useCrossOriginCookies = isHttps && (env.nodeEnv === "production" || isCrossOrigin);
  const trustedOrigins = [env.clientUrl];

  if (env.nodeEnv !== "production") {
    trustedOrigins.push("http://localhost:3000", "http://127.0.0.1:3000");
  }

  auth = betterAuth({
    database: mongodbAdapter(getDB(), { transaction: false }),
    baseURL: env.betterAuthUrl,
    secret: env.betterAuthSecret,
    trustedOrigins,
    advanced: {
      useSecureCookies: isHttps,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: useCrossOriginCookies ? "none" : "lax",
        secure: useCrossOriginCookies || isHttps,
        path: "/",
      },
    },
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
    plugins: [
      jwt({
        jwt: {
          issuer: env.betterAuthUrl,
          audience: env.betterAuthUrl,
          expirationTime: "15m",
          definePayload: ({ user }) => ({
            id: user.id,
            email: user.email,
            name: user.name,
          }),
        },
      }),
    ],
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
