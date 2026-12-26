import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getDB } from "../config/db.js";
import { getAdminSession } from "./admin-auth.js";

const router = express.Router();
const ROLES = new Set(["customer", "manager", "admin"]);

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function userIdentifiers(value) {
  const plainId = toPlainId(value);
  if (!plainId) return [];
  return ObjectId.isValid(plainId) ? [plainId, new ObjectId(plainId)] : [plainId];
}

function userQuery(id) {
  const identifiers = userIdentifiers(id);
  return { $or: [{ id: { $in: identifiers } }, { _id: { $in: identifiers } }] };
}

function serializeUser(user) {
  const role = ROLES.has(user.role) ? user.role : "customer";
  return {
    id: user.id || toPlainId(user._id),
    name: user.name || "Unnamed user",
    email: user.email || "",
    image: user.image || null,
    phone: user.phone || "",
    role,
    roleLabel: role === "manager" ? "Catering Manager" : role.charAt(0).toUpperCase() + role.slice(1),
    isActive: user.isActive !== false,
    createdAt: user.createdAt || null,
  };
}

function paginationQuery(query) {
  const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 5, 1), 50);
  return { page, limit };
}

router.get("/customers", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const usersCollection = getDB().collection("user");
    const { page, limit } = paginationQuery(req.query);
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const role = typeof req.query.role === "string" ? req.query.role : "all";
    const conditions = [];

    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      conditions.push({ $or: [{ name: expression }, { email: expression }, { phone: expression }] });
    }
    if (role !== "all" && ROLES.has(role)) conditions.push({ role });

    const filter = conditions.length === 0 ? {} : conditions.length === 1 ? conditions[0] : { $and: conditions };
    const thirtyDaysAgo = new Date(Date.now() - (30 * 24 * 60 * 60 * 1000));
    const [totalCustomers, activeCustomers, recentlyRegisteredCustomers, totalMatching, users] = await Promise.all([
      usersCollection.countDocuments({}),
      usersCollection.countDocuments({ isActive: { $ne: false } }),
      usersCollection.countDocuments({ createdAt: { $gte: thirtyDaysAgo } }),
      usersCollection.countDocuments(filter),
      usersCollection.find(filter, { projection: { id: 1, _id: 1, name: 1, email: 1, image: 1, phone: 1, role: 1, isActive: 1, createdAt: 1 } }).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    ]);
    const totalPages = totalMatching === 0 ? 0 : Math.ceil(totalMatching / limit);
    const currentPage = totalPages === 0 ? 1 : Math.min(page, totalPages);

    return res.status(200).json({
      data: users.map(serializeUser),
      stats: { totalCustomers, activeCustomers, recentlyRegisteredCustomers },
      pagination: { totalCustomers: totalMatching, currentPage, totalPages, limit },
    });
  } catch (error) {
    return next(error);
  }
});

router.patch("/customers/:id/role", async (req, res, next) => {
  try {
    const session = await getAdminSession(req);
    const role = typeof req.body?.role === "string" ? req.body.role.trim().toLowerCase() : "";
    if (!["customer", "manager"].includes(role)) return res.status(400).json({ message: "Role must be customer or manager." });

    const usersCollection = getDB().collection("user");
    const user = await usersCollection.findOne(userQuery(req.params.id));
    if (!user) return res.status(404).json({ message: "User account not found." });
    if ((user.role || "customer").toLowerCase() === "admin") return res.status(403).json({ message: "Admin accounts cannot be changed from this page." });
    if (toPlainId(user.id || user._id) === toPlainId(session.user.id)) return res.status(409).json({ message: "You cannot change your own admin access from this page." });

    const now = new Date();
    await usersCollection.updateOne({ _id: user._id }, { $set: { role, updatedAt: now } });
    const profileCollection = getCollection("managerProfiles");
    const userId = user.id || toPlainId(user._id);
    if (role === "manager") {
      await profileCollection.updateOne(
        { userId },
        { $set: { isActive: true, updatedAt: now }, $setOnInsert: { userId, businessName: "Business profile pending", createdAt: now } },
        { upsert: true },
      );
    } else {
      await profileCollection.updateOne({ userId }, { $set: { isActive: false, updatedAt: now } });
    }

    return res.status(200).json({ message: `User role changed to ${role} successfully.`, data: serializeUser({ ...user, role }) });
  } catch (error) {
    return next(error);
  }
});

export default router;
