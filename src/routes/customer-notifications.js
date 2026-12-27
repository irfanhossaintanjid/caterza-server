import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getTrustedSession } from "../middleware/auth.js";
import { serializeNotification } from "../lib/notifications.js";

const router = express.Router();
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function getCustomerSession(req) {
  const session = getTrustedSession(req);

  if (!session?.user) {
    const error = new Error("You must be signed in to view notifications.");
    error.statusCode = 401;
    throw error;
  }

  if ((session.user.role || "customer") !== "customer") {
    const error = new Error("Only customer accounts can view these notifications.");
    error.statusCode = 403;
    throw error;
  }

  return session;
}

router.get("/notifications", async (req, res, next) => {
  try {
    const session = getCustomerSession(req);
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Math.min(Math.max(Number.isInteger(requestedLimit) && requestedLimit > 0 ? requestedLimit : DEFAULT_LIMIT, 1), MAX_LIMIT);
    const notificationsCollection = getCollection("notifications");
    const [notifications, unreadCount] = await Promise.all([
      notificationsCollection.find({ userId: session.user.id }).sort({ createdAt: -1, _id: -1 }).limit(limit).toArray(),
      notificationsCollection.countDocuments({ userId: session.user.id, isRead: false }),
    ]);

    return res.status(200).json({ data: notifications.map(serializeNotification), unreadCount });
  } catch (error) {
    return next(error);
  }
});

router.patch("/notifications/read-all", async (req, res, next) => {
  try {
    const session = getCustomerSession(req);
    const now = new Date();
    const result = await getCollection("notifications").updateMany(
      { userId: session.user.id, isRead: false },
      { $set: { isRead: true, readAt: now, updatedAt: now } },
    );

    return res.status(200).json({ message: "All notifications marked as read.", modifiedCount: result.modifiedCount });
  } catch (error) {
    return next(error);
  }
});

router.patch("/notifications/:id/read", async (req, res, next) => {
  try {
    const session = getCustomerSession(req);
    const notificationId = ObjectId.isValid(req.params.id) ? new ObjectId(req.params.id) : null;
    if (!notificationId) return res.status(400).json({ message: "Invalid notification ID." });

    const notificationsCollection = getCollection("notifications");
    const now = new Date();
    const result = await notificationsCollection.updateOne(
      { _id: notificationId, userId: session.user.id },
      { $set: { isRead: true, readAt: now, updatedAt: now } },
    );
    if (!result.matchedCount) return res.status(404).json({ message: "Notification not found." });

    const notification = await notificationsCollection.findOne({ _id: notificationId });
    return res.status(200).json({ message: "Notification marked as read.", data: serializeNotification(notification) });
  } catch (error) {
    return next(error);
  }
});

export default router;
