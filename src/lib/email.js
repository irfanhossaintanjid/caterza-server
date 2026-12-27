import { env } from "../config/env.js";

const RESEND_API_URL = "https://api.resend.com/emails";
const DEFAULT_FROM = "Caterza <onboarding@resend.dev>";
const EMAIL_TIMEOUT_MS = 8000;

function getResendApiKey() {
  return process.env.RESEND_API_KEY?.trim() || "";
}

function getEmailFrom() {
  return process.env.EMAIL_FROM?.trim() || DEFAULT_FROM;
}

export function isEmailConfigured() {
  return Boolean(getResendApiKey());
}

function toPlainId(value) {
  return value?.toString?.() ?? value ?? "";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatMoney(amount) {
  const value = Number(amount);
  return Number.isFinite(value)
    ? `BDT ${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
    : "BDT 0";
}

function formatDate(value) {
  if (!value) return "Not specified";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function formatDateTime(value) {
  if (!value) return "Not specified";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

function getCustomerName(customerName, fallback = "there") {
  const trimmed = typeof customerName === "string" ? customerName.trim() : "";
  return trimmed || fallback;
}

function getPackageName(booking) {
  return booking?.packageSnapshot?.name || booking?.packageName || "your catering package";
}

function bookingLink(bookingId) {
  return `${env.clientUrl}/dashboard/bookings/${encodeURIComponent(toPlainId(bookingId))}`;
}

function buildEmailHtml({ preheader, heading, greeting, intro, details, ctaLabel, ctaUrl, closing }) {
  const detailRows = (details || [])
    .map(({ label, value }) => `
      <tr>
        <td style="padding:8px 0;color:#78918c;font-size:12px;border-bottom:1px solid #edf3f1;">${escapeHtml(label)}</td>
        <td style="padding:8px 0;color:#193936;font-size:12px;font-weight:700;text-align:right;border-bottom:1px solid #edf3f1;">${escapeHtml(value)}</td>
      </tr>`)
    .join("");

  const cta = ctaLabel && ctaUrl
    ? `<p style="margin:26px 0 0;"><a href="${escapeHtml(ctaUrl)}" style="display:inline-block;border-radius:10px;background:#145b59;color:#ffffff;font-size:13px;font-weight:700;padding:12px 20px;text-decoration:none;">${escapeHtml(ctaLabel)}</a></p>`
    : "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(heading)}</title>
  </head>
  <body style="margin:0;padding:0;background:#f2f8f7;font-family:Arial,Helvetica,sans-serif;color:#193936;">
    <span style="display:none;font-size:1px;color:#f2f8f7;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">${escapeHtml(preheader || heading)}</span>
    <div style="max-width:600px;margin:0 auto;padding:28px 16px;">
      <div style="border-radius:16px;background:#ffffff;border:1px solid #dce8e3;overflow:hidden;">
        <div style="background:#145b59;padding:20px 26px;">
          <p style="margin:0;color:#ffffff;font-size:20px;font-weight:700;letter-spacing:-0.02em;">Caterza</p>
          <p style="margin:4px 0 0;color:#b9e6d7;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;">Catering for every special moment</p>
        </div>
        <div style="padding:26px;">
          <h1 style="margin:0;font-size:20px;line-height:1.3;color:#193936;">${escapeHtml(heading)}</h1>
          <p style="margin:14px 0 0;font-size:13px;line-height:1.65;color:#526d67;">Hi ${escapeHtml(greeting)},</p>
          <p style="margin:8px 0 0;font-size:13px;line-height:1.65;color:#526d67;">${escapeHtml(intro)}</p>
          ${detailRows ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:18px;border-collapse:collapse;">${detailRows}</table>` : ""}
          ${cta}
          <p style="margin:24px 0 0;font-size:12px;line-height:1.6;color:#78918c;">${escapeHtml(closing || "You can review all of your bookings and payments in your Caterza dashboard.")}</p>
        </div>
      </div>
      <p style="margin:16px 0 0;text-align:center;font-size:10px;line-height:1.6;color:#8aa39d;">This is an automated message from Caterza. Please do not reply directly to this email.</p>
    </div>
  </body>
</html>`;
}

function buildEmailText({ greeting, heading, intro, details, ctaLabel, ctaUrl, closing }) {
  const lines = [
    heading,
    "",
    `Hi ${greeting},`,
    "",
    intro,
  ];

  if (details?.length) {
    lines.push("");
    for (const { label, value } of details) lines.push(`${label}: ${value}`);
  }

  if (ctaLabel && ctaUrl) {
    lines.push("", `${ctaLabel}: ${ctaUrl}`);
  }

  lines.push("", closing || "You can review all of your bookings and payments in your Caterza dashboard.");
  lines.push("", "This is an automated message from Caterza.");
  return lines.join("\n");
}

export async function sendEmail({ to, subject, html, text, idempotencyKey }) {
  const recipient = typeof to === "string" ? to.trim() : "";
  if (!recipient) return { sent: false, skipped: true, reason: "missing_recipient" };

  const apiKey = getResendApiKey();
  if (!apiKey) return { sent: false, skipped: true, reason: "not_configured" };

  try {
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    };
    if (idempotencyKey) headers["Idempotency-Key"] = String(idempotencyKey).slice(0, 256);

    const response = await fetch(RESEND_API_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({
        from: getEmailFrom(),
        to: [recipient],
        subject,
        html,
        text,
      }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(EMAIL_TIMEOUT_MS) : undefined,
    });

    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      console.error(`Email delivery failed with status ${response.status}:`, payload?.message || "Unknown email provider error");
      return { sent: false, skipped: false, reason: "provider_error", status: response.status };
    }

    const payload = await response.json().catch(() => null);
    return { sent: true, skipped: false, id: payload?.id || null };
  } catch (error) {
    console.error("Unable to send email notification:", error?.message || "Unknown email delivery error");
    return { sent: false, skipped: false, reason: "request_failed" };
  }
}

export function buildBookingRequestReceivedEmail({ customerName, booking }) {
  const bookingId = toPlainId(booking?._id);
  const bookingNumber = booking?.bookingNumber || bookingId;
  const greeting = getCustomerName(customerName);
  const heading = "Booking request received";
  const intro = `We have received your booking request #${bookingNumber} for ${getPackageName(booking)}. The catering manager will review it and you will receive another email as soon as it is accepted or rejected.`;
  const details = [
    { label: "Booking number", value: `#${bookingNumber}` },
    { label: "Package", value: getPackageName(booking) },
    { label: "Event date", value: formatDate(booking?.eventDate) },
    { label: "Event location", value: booking?.eventLocation || "Not specified" },
    { label: "Guests", value: booking?.guestCount ?? "Not specified" },
    { label: "Estimated total", value: formatMoney(booking?.totalAmount) },
  ];
  const ctaLabel = "View booking details";
  const ctaUrl = bookingId ? bookingLink(bookingId) : env.clientUrl;
  const closing = "You can track the status of this request at any time from your Caterza dashboard.";

  return {
    subject: `Booking request received - #${bookingNumber}`,
    html: buildEmailHtml({ preheader: intro, heading, greeting, intro, details, ctaLabel, ctaUrl, closing }),
    text: buildEmailText({ greeting, heading, intro, details, ctaLabel, ctaUrl, closing }),
  };
}

export async function sendBookingRequestReceivedEmail({ to, customerName, booking }) {
  const content = buildBookingRequestReceivedEmail({ customerName, booking });
  return sendEmail({
    to,
    ...content,
    idempotencyKey: `booking-request:${toPlainId(booking?._id)}`,
  });
}

export function buildBookingStatusEmail({ customerName, booking, status }) {
  const bookingId = toPlainId(booking?._id);
  const bookingNumber = booking?.bookingNumber || bookingId;
  const packageName = getPackageName(booking);
  const greeting = getCustomerName(customerName);
  const isAccepted = status === "confirmed";
  const heading = isAccepted ? "Your booking has been accepted" : "Your booking request was rejected";
  const intro = isAccepted
    ? `Good news! The catering manager accepted and confirmed your booking #${bookingNumber} for ${packageName}. The catering team will keep you updated as preparation begins.`
    : `Unfortunately, the catering manager rejected your booking request #${bookingNumber} for ${packageName}. You can explore other catering packages or contact the manager for more information.`;
  const details = [
    { label: "Booking number", value: `#${bookingNumber}` },
    { label: "Package", value: packageName },
    { label: "Event date", value: formatDate(booking?.eventDate) },
    { label: "Event location", value: booking?.eventLocation || "Not specified" },
    { label: "Guests", value: booking?.guestCount ?? "Not specified" },
    { label: "Estimated total", value: formatMoney(booking?.totalAmount) },
    { label: "Status", value: isAccepted ? "Confirmed" : "Rejected" },
  ];
  const ctaLabel = "View booking details";
  const ctaUrl = bookingId ? bookingLink(bookingId) : env.clientUrl;
  const closing = isAccepted
    ? "You can follow every milestone of your event from your Caterza dashboard."
    : "Your dashboard always shows the latest status of your booking requests.";

  return {
    subject: isAccepted ? `Booking accepted - #${bookingNumber}` : `Booking request rejected - #${bookingNumber}`,
    html: buildEmailHtml({ preheader: intro, heading, greeting, intro, details, ctaLabel, ctaUrl, closing }),
    text: buildEmailText({ greeting, heading, intro, details, ctaLabel, ctaUrl, closing }),
  };
}

export async function sendBookingStatusEmail({ to, customerName, booking, status }) {
  if (!["confirmed", "rejected"].includes(status)) {
    return { sent: false, skipped: true, reason: "unsupported_status" };
  }

  const content = buildBookingStatusEmail({ customerName, booking, status });
  return sendEmail({
    to,
    ...content,
    idempotencyKey: `booking-status:${toPlainId(booking?._id)}:${status}`,
  });
}

export function buildPaymentCompletedEmail({ customerName, booking, payment }) {
  const bookingId = toPlainId(booking?._id);
  const bookingNumber = booking?.bookingNumber || bookingId;
  const packageName = getPackageName(booking);
  const greeting = getCustomerName(customerName);
  const heading = "Payment completed successfully";
  const intro = `Thank you! We received your full payment for booking #${bookingNumber} (${packageName}). Your payment is confirmed and your PDF receipt is ready to download from your dashboard.`;
  const details = [
    { label: "Transaction ID", value: payment?.transactionId || "Recorded" },
    { label: "Booking number", value: `#${bookingNumber}` },
    { label: "Package", value: packageName },
    { label: "Amount paid", value: formatMoney(payment?.amount ?? booking?.totalAmount) },
    { label: "Payment method", value: payment?.paymentMethod || "Stripe" },
    { label: "Paid at", value: formatDateTime(payment?.paidAt || payment?.paymentDate) },
  ];
  const ctaLabel = "View booking & download receipt";
  const ctaUrl = bookingId ? bookingLink(bookingId) : `${env.clientUrl}/dashboard/customer/payments`;
  const closing = "You can download the PDF receipt any time from your payment history.";

  return {
    subject: `Payment completed - Booking #${bookingNumber}`,
    html: buildEmailHtml({ preheader: intro, heading, greeting, intro, details, ctaLabel, ctaUrl, closing }),
    text: buildEmailText({ greeting, heading, intro, details, ctaLabel, ctaUrl, closing }),
  };
}

export async function sendPaymentCompletedEmail({ to, customerName, booking, payment }) {
  const content = buildPaymentCompletedEmail({ customerName, booking, payment });
  return sendEmail({
    to,
    ...content,
    idempotencyKey: `payment-success:${toPlainId(booking?._id)}`,
  });
}
