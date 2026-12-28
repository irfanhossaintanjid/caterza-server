import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 48;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const BRAND = rgb(0.078, 0.357, 0.349);
const BRAND_LIGHT = rgb(0.925, 0.973, 0.957);
const TEXT_DARK = rgb(0.098, 0.224, 0.212);
const TEXT_MUTED = rgb(0.412, 0.502, 0.478);
const BORDER = rgb(0.863, 0.91, 0.89);
const WHITE = rgb(1, 1, 1);

function sanitizePdfText(value) {
  return String(value ?? "")
    .replaceAll("৳", "BDT ")
    .replaceAll("–", "-")
    .replaceAll("—", "-")
    .replaceAll("’", "'")
    .replaceAll("‘", "'")
    .replaceAll("“", '"')
    .replaceAll("”", '"')
    .replaceAll("…", "...")
    .replaceAll("•", "-")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatMoney(amount) {
  const value = Number(amount);
  return `BDT ${(Number.isFinite(value) ? value : 0).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

function formatDate(value) {
  if (!value) return "Not specified";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return sanitizePdfText(value);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function formatDateTime(value) {
  if (!value) return "Not specified";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return sanitizePdfText(value);
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

function wrapText(text, font, size, maxWidth) {
  const value = sanitizePdfText(text);
  if (!value) return [""];

  const lines = [];
  let currentLine = "";

  for (const word of value.split(" ")) {
    const candidate = currentLine ? `${currentLine} ${word}` : word;

    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      currentLine = candidate;
      continue;
    }

    if (currentLine) lines.push(currentLine);

    let remaining = word;
    while (font.widthOfTextAtSize(remaining, size) > maxWidth && remaining.length > 1) {
      let cut = remaining.length - 1;
      while (cut > 1 && font.widthOfTextAtSize(`${remaining.slice(0, cut)}-`, size) > maxWidth) cut -= 1;
      lines.push(`${remaining.slice(0, cut)}-`);
      remaining = remaining.slice(cut);
    }
    currentLine = remaining;
  }

  if (currentLine) lines.push(currentLine);
  return lines;
}

function drawRightAligned(page, text, { x, y, font, size, color }) {
  const value = sanitizePdfText(text);
  const width = font.widthOfTextAtSize(value, size);
  page.drawText(value, { x: x - width, y, size, font, color });
}

function drawKeyValue(page, label, value, { x, y, labelFont, valueFont, maxValueWidth }) {
  page.drawText(sanitizePdfText(label), { x, y, size: 8, font: labelFont, color: TEXT_MUTED });
  const lines = wrapText(value, valueFont, 10, maxValueWidth);
  lines.forEach((line, index) => {
    page.drawText(line, { x, y: y - 14 - index * 13, size: 10, font: valueFont, color: TEXT_DARK });
  });
  return y - 14 - lines.length * 13 - 6;
}

function drawWrappedRight(page, text, { x, y, font, size, color, maxWidth, lineHeight = size + 3 }) {
  const lines = wrapText(text, font, size, maxWidth);
  lines.forEach((line, index) => {
    drawRightAligned(page, line, { x, y: y - index * lineHeight, font, size, color });
  });
  return lines.length * lineHeight;
}

function keyValueHeight(value, valueFont, maxValueWidth) {
  return 20 + wrapText(value, valueFont, 10, maxValueWidth).length * 13;
}

function getBookingId(booking) {
  return booking?._id?.toString?.() ?? booking?._id ?? "";
}

async function renderDocumentPdf({ documentType, booking, payment = null, customer = {} }) {
  const pdfDocument = await PDFDocument.create();
  let page = pdfDocument.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  const font = await pdfDocument.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDocument.embedFont(StandardFonts.HelveticaBold);

  const isReceipt = documentType === "receipt";
  const packageName = booking?.packageSnapshot?.name || booking?.packageName || "Catering package";
  const packageCategory = booking?.packageSnapshot?.category || booking?.category || "";
  const bookingNumber = booking?.bookingNumber || getBookingId(booking) || "N/A";
  const guestCount = Number(booking?.guestCount) || 0;
  const pricePerPerson = Number(booking?.pricePerPerson ?? booking?.packageSnapshot?.pricePerPerson) || 0;
  const totalAmount = Number(booking?.totalAmount) || 0;
  const customerName = customer?.name || "Caterza customer";
  const customerEmail = customer?.email || "Email not available";
  const transactionId = payment?.transactionId || booking?.transactionId || null;
  const paymentStatus = String(payment?.status || (booking?.paymentStatus === "paid" ? "paid" : "unpaid")).toLowerCase();
  const isPaid = paymentStatus === "paid" || paymentStatus === "refunded";
  const paidAt = payment?.paidAt || payment?.paymentDate || null;
  const amountPaid = payment ? Number(payment.amount) || totalAmount : isPaid ? totalAmount : 0;
  const title = isReceipt ? "PAYMENT RECEIPT" : "INVOICE";
  const documentNumber = isReceipt ? transactionId || `RCPT-${bookingNumber}` : bookingNumber;
  const generatedAt = new Date();

  // Header band grows to keep unusually long receipt references above the
  // document body instead of colliding with the issue date.
  const documentNumberLabel = `${isReceipt ? "Receipt No." : "Invoice No."} `;
  const documentNumberWidth = CONTENT_WIDTH / 2 - 8;
  const documentNumberLines = wrapText(`${documentNumberLabel}${documentNumber}`, font, 8, documentNumberWidth);
  const headerHeight = Math.max(112, 100 + documentNumberLines.length * 10);
  page.drawRectangle({ x: 0, y: PAGE_HEIGHT - headerHeight, width: PAGE_WIDTH, height: headerHeight, color: BRAND });
  page.drawText("CATERZA", { x: MARGIN, y: PAGE_HEIGHT - 56, size: 24, font: boldFont, color: WHITE });
  page.drawText("Catering for every special moment", { x: MARGIN, y: PAGE_HEIGHT - 74, size: 9, font, color: rgb(0.82, 0.94, 0.9) });
  page.drawText("caterza-client.vercel.app", { x: MARGIN, y: PAGE_HEIGHT - 90, size: 8, font, color: rgb(0.82, 0.94, 0.9) });
  drawRightAligned(page, title, { x: PAGE_WIDTH - MARGIN, y: PAGE_HEIGHT - 56, font: boldFont, size: 16, color: WHITE });
  drawWrappedRight(page, `${documentNumberLabel}${documentNumber}`, { x: PAGE_WIDTH - MARGIN, y: PAGE_HEIGHT - 76, font, size: 8, color: rgb(0.82, 0.94, 0.9), maxWidth: documentNumberWidth, lineHeight: 10 });
  const issuedY = PAGE_HEIGHT - 90 - (documentNumberLines.length - 1) * 10;
  drawRightAligned(page, `Issued ${formatDateTime(generatedAt)}`, { x: PAGE_WIDTH - MARGIN, y: issuedY, font, size: 8, color: rgb(0.82, 0.94, 0.9) });

  let cursorY = PAGE_HEIGHT - headerHeight - 36;

  // Status row
  const statusLabel = isPaid ? (paymentStatus === "refunded" ? "REFUNDED" : "PAID") : paymentStatus === "pending" ? "PAYMENT PENDING" : "PAYMENT DUE";
  page.drawText("STATUS", { x: MARGIN, y: cursorY, size: 8, font: boldFont, color: TEXT_MUTED });
  const statusWidth = boldFont.widthOfTextAtSize(statusLabel, 9) + 18;
  page.drawRectangle({ x: MARGIN, y: cursorY - 24, width: statusWidth, height: 20, color: isPaid ? rgb(0.902, 0.976, 0.953) : rgb(1, 0.973, 0.914), borderColor: isPaid ? rgb(0.725, 0.902, 0.843) : rgb(0.941, 0.875, 0.725), borderWidth: 0.6 });
  page.drawText(statusLabel, { x: MARGIN + 9, y: cursorY - 18, size: 9, font: boldFont, color: isPaid ? rgb(0.15, 0.447, 0.404) : rgb(0.643, 0.467, 0.169) });

  drawRightAligned(page, isReceipt ? "Official payment receipt" : isPaid ? "Paid invoice" : "Payment due upon completion", { x: PAGE_WIDTH - MARGIN, y: cursorY - 18, font, size: 10, color: TEXT_MUTED });

  cursorY -= 58;

  // Billed to / Booking details boxes. Height follows wrapped values so long
  // names, references, event types, and locations stay inside their columns.
  let boxTop = cursorY;
  const leftWidth = 196;
  const gap = 18;
  const rightX = MARGIN + leftWidth + gap;
  const rightWidth = CONTENT_WIDTH - leftWidth - gap;
  const leftX = MARGIN + 12;
  const leftValueWidth = leftWidth - 24;
  const rightColWidth = (rightWidth - 36) / 2;
  const rightFullWidth = rightWidth - 24;
  const rightCol1 = rightX + 12;
  const rightCol2 = rightX + 12 + rightColWidth + 12;
  const eventType = booking?.eventType || "Not specified";
  const eventLocation = booking?.eventLocation || "Not specified";
  const guestLabel = guestCount ? `${guestCount} guests` : "Not specified";
  const leftContentHeight = keyValueHeight(customerName, boldFont, leftValueWidth)
    + keyValueHeight(customerEmail, font, leftValueWidth)
    + keyValueHeight(`#${bookingNumber}`, boldFont, leftValueWidth);
  const eventFirstRowHeight = Math.max(
    keyValueHeight(formatDate(booking?.eventDate), boldFont, rightColWidth),
    keyValueHeight(guestLabel, font, rightColWidth),
  );
  const rightContentHeight = eventFirstRowHeight + 4
    + keyValueHeight(eventType, boldFont, rightFullWidth)
    + keyValueHeight(eventLocation, font, rightFullWidth);
  const boxHeight = 48 + Math.max(leftContentHeight, rightContentHeight);
  if (boxTop - boxHeight < 120) {
    page = pdfDocument.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    page.drawRectangle({ x: 0, y: PAGE_HEIGHT - 72, width: PAGE_WIDTH, height: 72, color: BRAND });
    page.drawText("CATERZA", { x: MARGIN, y: PAGE_HEIGHT - 42, size: 20, font: boldFont, color: WHITE });
    page.drawText(`${title} - continued`, { x: MARGIN, y: PAGE_HEIGHT - 58, size: 8, font, color: rgb(0.82, 0.94, 0.9) });
    boxTop = PAGE_HEIGHT - 100;
  }
  const fieldsTop = boxTop - 38;
  page.drawRectangle({ x: MARGIN, y: boxTop - boxHeight, width: leftWidth, height: boxHeight, color: rgb(0.973, 0.988, 0.984), borderColor: BORDER, borderWidth: 0.6 });
  page.drawRectangle({ x: rightX, y: boxTop - boxHeight, width: rightWidth, height: boxHeight, color: rgb(0.973, 0.988, 0.984), borderColor: BORDER, borderWidth: 0.6 });
  page.drawText("BILLED TO", { x: leftX, y: boxTop - 20, size: 8, font: boldFont, color: TEXT_MUTED });
  page.drawText("EVENT DETAILS", { x: rightX + 12, y: boxTop - 20, size: 8, font: boldFont, color: TEXT_MUTED });

  let leftY = drawKeyValue(page, "Customer", customerName, { x: leftX, y: fieldsTop, labelFont: font, valueFont: boldFont, maxValueWidth: leftValueWidth });
  leftY = drawKeyValue(page, "Email", customerEmail, { x: leftX, y: leftY, labelFont: font, valueFont: font, maxValueWidth: leftValueWidth });
  drawKeyValue(page, "Booking reference", `#${bookingNumber}`, { x: leftX, y: leftY, labelFont: font, valueFont: boldFont, maxValueWidth: leftValueWidth });

  const eventFirstRowBottom = Math.min(
    drawKeyValue(page, "Event date", formatDate(booking?.eventDate), { x: rightCol1, y: fieldsTop, labelFont: font, valueFont: boldFont, maxValueWidth: rightColWidth }),
    drawKeyValue(page, "Guests", guestLabel, { x: rightCol2, y: fieldsTop, labelFont: font, valueFont: font, maxValueWidth: rightColWidth }),
  );
  const eventTypeTop = eventFirstRowBottom - 4;
  const eventLocationTop = drawKeyValue(page, "Event type", eventType, { x: rightCol1, y: eventTypeTop, labelFont: font, valueFont: boldFont, maxValueWidth: rightFullWidth });
  drawKeyValue(page, "Event location", eventLocation, { x: rightCol1, y: eventLocationTop, labelFont: font, valueFont: font, maxValueWidth: rightFullWidth });

  cursorY = boxTop - boxHeight - 28;

  const descriptionWidth = 260;
  const descriptionLines = wrapText(packageName, boldFont, 10, descriptionWidth);
  const subLine = wrapText(`${packageCategory ? `${packageCategory} - ` : ""}Event catering package, per person`, font, 8, descriptionWidth);
  const quantityLines = wrapText(guestCount ? `${guestCount}` : "-", font, 10, 42);
  const unitPriceLines = wrapText(pricePerPerson ? formatMoney(pricePerPerson) : "-", font, 10, 82);
  const amountLines = wrapText(formatMoney(totalAmount), boldFont, 10, 72);
  const rowHeight = Math.max(descriptionLines.length * 13 + subLine.length * 11 + 4, quantityLines.length * 12, unitPriceLines.length * 12, amountLines.length * 12);
  const tableHeight = 18 + 22 + 14 + rowHeight + 14;
  if (cursorY - tableHeight < 240) {
    page = pdfDocument.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    page.drawRectangle({ x: 0, y: PAGE_HEIGHT - 72, width: PAGE_WIDTH, height: 72, color: BRAND });
    page.drawText("CATERZA", { x: MARGIN, y: PAGE_HEIGHT - 42, size: 20, font: boldFont, color: WHITE });
    page.drawText(`${title} - continued`, { x: MARGIN, y: PAGE_HEIGHT - 58, size: 8, font, color: rgb(0.82, 0.94, 0.9) });
    cursorY = PAGE_HEIGHT - 100;
  }

  // Line items table
  page.drawText("ORDER SUMMARY", { x: MARGIN, y: cursorY, size: 8, font: boldFont, color: TEXT_MUTED });
  cursorY -= 18;
  page.drawRectangle({ x: MARGIN, y: cursorY - 4, width: CONTENT_WIDTH, height: 22, color: BRAND_LIGHT });
  const descriptionX = MARGIN + 8;
  const columnQty = MARGIN + 318;
  const columnUnit = MARGIN + 410;
  const columnAmount = PAGE_WIDTH - MARGIN - 8;
  page.drawText("DESCRIPTION", { x: MARGIN + 8, y: cursorY + 3, size: 8, font: boldFont, color: BRAND });
  drawRightAligned(page, "QTY", { x: columnQty, y: cursorY + 3, font: boldFont, size: 8, color: BRAND });
  drawRightAligned(page, "UNIT PRICE", { x: columnUnit, y: cursorY + 3, font: boldFont, size: 8, color: BRAND });
  drawRightAligned(page, "AMOUNT", { x: columnAmount, y: cursorY + 3, font: boldFont, size: 8, color: BRAND });

  cursorY -= 22;
  descriptionLines.forEach((line, index) => {
    page.drawText(line, { x: descriptionX, y: cursorY - 14 - index * 13, size: 10, font: boldFont, color: TEXT_DARK });
  });
  subLine.forEach((line, index) => {
    page.drawText(line, { x: descriptionX, y: cursorY - 14 - descriptionLines.length * 13 - 3 - index * 11, size: 8, font, color: TEXT_MUTED });
  });
  const rowTop = cursorY - 14;
  quantityLines.forEach((line, index) => drawRightAligned(page, line, { x: columnQty, y: rowTop - index * 12, font, size: 10, color: TEXT_DARK }));
  unitPriceLines.forEach((line, index) => drawRightAligned(page, line, { x: columnUnit, y: rowTop - index * 12, font, size: 10, color: TEXT_DARK }));
  amountLines.forEach((line, index) => drawRightAligned(page, line, { x: columnAmount, y: rowTop - index * 12, font: boldFont, size: 10, color: TEXT_DARK }));
  cursorY -= 14 + rowHeight + 14;

  page.drawLine({ start: { x: MARGIN, y: cursorY }, end: { x: PAGE_WIDTH - MARGIN, y: cursorY }, thickness: 0.6, color: BORDER });

  // Totals block (right side)
  cursorY -= 22;
  const totalsLabelX = MARGIN + 300;
  const rowGap = 20;
  page.drawText("Package total", { x: totalsLabelX, y: cursorY, font, size: 10, color: TEXT_MUTED });
  drawRightAligned(page, formatMoney(totalAmount), { x: columnAmount, y: cursorY, font, size: 10, color: TEXT_DARK });
  cursorY -= rowGap;

  if (payment || isPaid) {
    page.drawText("Amount paid", { x: totalsLabelX, y: cursorY, font, size: 10, color: TEXT_MUTED });
    drawRightAligned(page, formatMoney(amountPaid), { x: columnAmount, y: cursorY, font, size: 10, color: TEXT_DARK });
    cursorY -= rowGap;
    page.drawText(paymentStatus === "refunded" ? "Refunded" : "Balance due", { x: totalsLabelX, y: cursorY, font: boldFont, size: 10, color: TEXT_DARK });
    drawRightAligned(page, formatMoney(0), { x: columnAmount, y: cursorY, font: boldFont, size: 10, color: TEXT_DARK });
    cursorY -= 12;
  } else {
    page.drawLine({ start: { x: totalsLabelX, y: cursorY + 10 }, end: { x: PAGE_WIDTH - MARGIN, y: cursorY + 10 }, thickness: 0.6, color: BORDER });
    cursorY -= 12;
    page.drawText("Amount due", { x: totalsLabelX, y: cursorY, font: boldFont, size: 11, color: BRAND });
    drawRightAligned(page, formatMoney(totalAmount), { x: columnAmount, y: cursorY, font: boldFont, size: 11, color: BRAND });
    cursorY -= 8;
  }

  page.drawLine({ start: { x: MARGIN, y: cursorY }, end: { x: PAGE_WIDTH - MARGIN, y: cursorY }, thickness: 0.6, color: BORDER });
  cursorY -= 28;

  if (cursorY < 210) {
    page = pdfDocument.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    page.drawRectangle({ x: 0, y: PAGE_HEIGHT - 72, width: PAGE_WIDTH, height: 72, color: BRAND });
    page.drawText("CATERZA", { x: MARGIN, y: PAGE_HEIGHT - 42, size: 20, font: boldFont, color: WHITE });
    page.drawText(`${title} - continued`, { x: MARGIN, y: PAGE_HEIGHT - 58, size: 8, font, color: rgb(0.82, 0.94, 0.9) });
    cursorY = PAGE_HEIGHT - 100;
  }

  // Payment information
  page.drawText("PAYMENT INFORMATION", { x: MARGIN, y: cursorY, size: 8, font: boldFont, color: TEXT_MUTED });
  cursorY -= 20;
  const paymentLeftX = MARGIN + 8;
  const paymentMidX = MARGIN + 210;
  const paymentRightX = MARGIN + 390;
  const paymentBottom = Math.min(
    drawKeyValue(page, "Payment method", payment?.paymentMethod || (isPaid ? "Stripe" : "Not paid yet"), { x: paymentLeftX, y: cursorY, labelFont: font, valueFont: boldFont, maxValueWidth: 185 }),
    drawKeyValue(page, "Transaction ID", transactionId || "-", { x: paymentMidX, y: cursorY, labelFont: font, valueFont: font, maxValueWidth: 165 }),
    drawKeyValue(page, "Paid on", paidAt ? formatDateTime(paidAt) : "-", { x: paymentRightX, y: cursorY, labelFont: font, valueFont: font, maxValueWidth: 105 }),
  );
  cursorY = paymentBottom - 20;

  // Notes
  const noteText = isPaid
    ? "This document confirms that the booking amount shown above has been received in full. Keep it for your records."
    : paymentStatus === "pending"
      ? "A payment attempt is currently pending. This invoice becomes a receipt once the payment is confirmed."
      : "This invoice shows the total amount due for your completed event. Please complete payment from your Caterza dashboard.";
  const noteLines = wrapText(noteText, font, 9, CONTENT_WIDTH - 24);
  const noteHeight = noteLines.length * 12 + 20;
  if (cursorY - noteHeight < 76) {
    const continuationPage = pdfDocument.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    continuationPage.drawRectangle({ x: 0, y: PAGE_HEIGHT - 72, width: PAGE_WIDTH, height: 72, color: BRAND });
    continuationPage.drawText("CATERZA", { x: MARGIN, y: PAGE_HEIGHT - 42, size: 20, font: boldFont, color: WHITE });
    continuationPage.drawText(`${title} - continued`, { x: MARGIN, y: PAGE_HEIGHT - 58, size: 8, font, color: rgb(0.82, 0.94, 0.9) });
    page = continuationPage;
    cursorY = PAGE_HEIGHT - 100;
  }
  page.drawRectangle({ x: MARGIN, y: cursorY - noteHeight, width: CONTENT_WIDTH, height: noteHeight, color: rgb(0.973, 0.988, 0.984), borderColor: BORDER, borderWidth: 0.6 });
  noteLines.forEach((line, index) => {
    page.drawText(line, { x: MARGIN + 12, y: cursorY - 18 - index * 12, size: 9, font, color: TEXT_MUTED });
  });

  // Footer
  page.drawLine({ start: { x: MARGIN, y: 58 }, end: { x: PAGE_WIDTH - MARGIN, y: 58 }, thickness: 0.6, color: BORDER });
  page.drawText("Thank you for choosing Caterza!", { x: MARGIN, y: 42, size: 9, font: boldFont, color: BRAND });
  drawRightAligned(page, `Generated on ${formatDateTime(generatedAt)} (UTC)`, { x: PAGE_WIDTH - MARGIN, y: 42, font, size: 8, color: TEXT_MUTED });
  page.drawText("Caterza - catering booking and event management platform", { x: MARGIN, y: 28, size: 8, font, color: TEXT_MUTED });

  return pdfDocument.save();
}

export async function createPaymentReceiptPdf({ payment, booking, customer }) {
  return renderDocumentPdf({ documentType: "receipt", payment, booking, customer });
}

export async function createBookingInvoicePdf({ booking, payment = null, customer }) {
  return renderDocumentPdf({ documentType: "invoice", payment, booking, customer });
}
