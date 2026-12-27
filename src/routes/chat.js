import express from "express";
import { env } from "../config/env.js";
import { authenticateRequest } from "../middleware/auth.js";
import {
  buildChatPackageContext,
  buildChatSystemInstruction,
  normalizeChatbotError,
  validateChatMessages,
} from "../lib/chatbot.js";

const router = express.Router();
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 20;
const RATE_LIMIT_BUCKETS = new Map();
const DEFAULT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

function jsonError(res, message, status, retryAfterSeconds) {
  if (retryAfterSeconds) res.set("Retry-After", String(retryAfterSeconds));
  return res.status(status).json({
    message,
    recommendations: [],
    packageDataAvailable: true,
  });
}

function consumeRateLimit(req) {
  const now = Date.now();
  if (RATE_LIMIT_BUCKETS.size >= 100) {
    for (const [key, bucket] of RATE_LIMIT_BUCKETS) {
      if (bucket.resetAt <= now) RATE_LIMIT_BUCKETS.delete(key);
    }
  }

  const key = req.user?.id || req.ip || req.socket.remoteAddress || "anonymous";
  const bucket = RATE_LIMIT_BUCKETS.get(key);
  if (!bucket || bucket.resetAt <= now) {
    RATE_LIMIT_BUCKETS.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { allowed: true };
  }
  if (bucket.count >= RATE_LIMIT_MAX_REQUESTS) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }
  bucket.count += 1;
  return { allowed: true };
}

async function requestCloudflare(messages, systemInstruction) {
  const { cloudflareAccountId, cloudflareApiToken } = env;
  if (!cloudflareAccountId || !cloudflareApiToken) {
    return { ok: false, status: 503, message: "Caterza AI Assistant is not configured yet. Please try again later." };
  }

  const model = env.cloudflareAiModel || DEFAULT_MODEL;
  if (!/^@[\w.-]+\/[\w.-]+\/[\w.-]+$/.test(model)) {
    console.error("CLOUDFLARE_AI_MODEL has an invalid format.");
    return { ok: false, status: 503, message: "Caterza AI Assistant is not configured yet. Please try again later." };
  }
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cloudflareAccountId)}/ai/run/${model}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cloudflareApiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [
          { role: "system", content: systemInstruction },
          ...messages,
        ],
        temperature: 0.25,
        max_tokens: 700,
      }),
      signal: controller.signal,
    });

    let payload;
    try {
      payload = await response.json();
    } catch {
      console.error("Cloudflare Workers AI returned a non-JSON response.");
      return { ok: false, status: 502, message: normalizeChatbotError(502) };
    }

    if (!response.ok || payload?.success === false) {
      const errorCodes = Array.isArray(payload?.errors)
        ? payload.errors.map((item) => item?.code).filter(Number.isInteger)
        : [];
      console.error("Cloudflare Workers AI request failed:", response.status, errorCodes);
      return {
        ok: false,
        status: response.status === 429
          ? 429
          : [401, 403, 404, 410].includes(response.status)
            ? 503
            : 502,
        message: normalizeChatbotError(response.status),
      };
    }

    const message = typeof payload?.result?.response === "string"
      ? payload.result.response.trim()
      : "";
    if (!message) {
      console.error("Cloudflare Workers AI returned an empty or invalid response.");
      return { ok: false, status: 502, message: "Caterza AI Assistant returned an empty response. Please try again." };
    }

    return { ok: true, message };
  } catch (error) {
    console.error(
      "Cloudflare Workers AI network request failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return { ok: false, status: 502, message: normalizeChatbotError(502) };
  } finally {
    clearTimeout(timeout);
  }
}

router.post("/", async (req, res) => {
  if (env.chatbotRequireAuth) {
    try {
      await authenticateRequest(req);
    } catch (error) {
      const status = Number.isInteger(error?.statusCode) ? error.statusCode : 503;
      return jsonError(
        res,
        status >= 500 ? "Authentication verification is temporarily unavailable." : error.message,
        status,
      );
    }
  }

  const rateLimit = consumeRateLimit(req);
  if (!rateLimit.allowed) {
    return jsonError(
      res,
      "Too many assistant requests. Please wait a few minutes and try again.",
      429,
      rateLimit.retryAfterSeconds,
    );
  }

  const validation = validateChatMessages(req.body);
  if (!validation.ok) return jsonError(res, validation.error, 400);

  const latestMessage = validation.messages[validation.messages.length - 1].content;
  const packageContext = await buildChatPackageContext(latestMessage);
  const systemInstruction = buildChatSystemInstruction(packageContext.context);
  const providerResponse = await requestCloudflare(validation.messages, systemInstruction);
  if (!providerResponse.ok) {
    return jsonError(res, providerResponse.message, providerResponse.status);
  }

  return res.status(200).json({
    message: providerResponse.message,
    recommendations: packageContext.recommendations,
    packageDataAvailable: packageContext.available,
    ...(packageContext.warning ? { packageDataWarning: packageContext.warning } : {}),
  });
});

export default router;
