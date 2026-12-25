import dotenv from "dotenv";

dotenv.config();

function getRequiredEnv(name) {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`${name} is required. Add it to the environment configuration.`);
  }

  return value;
}

function getHttpOrigin(name) {
  const value = getRequiredEnv(name);
  let url;

  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid HTTP or HTTPS URL.`);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must use HTTP or HTTPS.`);
  }

  return url.origin;
}

const portValue = process.env.PORT?.trim() || "8000";
const port = Number(portValue);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}

const mongodbUri = getRequiredEnv("MONGODB_URI");
const betterAuthSecret = getRequiredEnv("BETTER_AUTH_SECRET");

if (!/^mongodb(?:\+srv)?:\/\//i.test(mongodbUri)) {
  throw new Error("MONGODB_URI must be a valid MongoDB connection string.");
}

export const env = Object.freeze({
  port,
  nodeEnv: process.env.NODE_ENV?.trim() || "development",
  mongodbUri,
  dbName: getRequiredEnv("DB_NAME"),
  clientUrl: getHttpOrigin("CLIENT_URL"),
  betterAuthUrl: getHttpOrigin("BETTER_AUTH_URL"),
  betterAuthSecret,
  googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || "",
  imgbbApiKey: process.env.IMGBB_API_KEY?.trim() || "",
});
