import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getDB } from "../config/db.js";
import { getAdminSession } from "./admin-auth.js";

const router = express.Router();
const MAX_PAGE_LIMIT = 50;

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function managerIdentifiers(value) {
  const plainId = toPlainId(value);
  if (!plainId) return [];
  return ObjectId.isValid(plainId) ? [plainId, new ObjectId(plainId)] : [plainId];
}

function managerUserQuery(id) {
  const identifiers = managerIdentifiers(id);
  return { $or: [{ id: { $in: identifiers } }, { _id: { $in: identifiers } }] };
}

function managerStatus(user, profile) {
  return user.isActive === false || profile?.isActive === false ? "inactive" : "active";
}

function serializeManager(user, profile) {
  const status = managerStatus(user, profile);
  return {
    id: user.id || toPlainId(user._id),
    name: user.name || "Manager",
    email: user.email || "",
    image: user.image || profile?.image || profile?.logo || null,
    phone: user.phone || profile?.contactPhone || profile?.phone || "",
    businessName: profile?.businessName || profile?.companyName || "Business profile pending",
    businessAddress: profile?.businessAddress || profile?.address || "Address not added yet",
    status,
    isActive: status === "active",
    createdAt: user.createdAt || profile?.createdAt || null,
  };
}

async function getProfilesForUsers(users) {
  const identifiers = users.flatMap((user) => managerIdentifiers(user.id || user._id));
  if (!identifiers.length) return new Map();

  const profiles = await getCollection("managerProfiles").find(
    { $or: [{ userId: { $in: identifiers } }, { _id: { $in: identifiers } }] },
    { projection: { userId: 1, _id: 1, businessName: 1, companyName: 1, businessAddress: 1, address: 1, contactPhone: 1, phone: 1, image: 1, logo: 1, isActive: 1, createdAt: 1 } },
  ).toArray();

  return new Map(profiles.flatMap((profile) => [profile.userId, profile._id].filter(Boolean).map((id) => [toPlainId(id), profile])));
}

function paginationQuery(query) {
  const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 5, 1), MAX_PAGE_LIMIT);
  return { page, limit };
}

function readManagerInput(body) {
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const businessName = typeof body?.businessName === "string" ? body.businessName.trim() : "";
  const contactPhone = typeof body?.contactPhone === "string" ? body.contactPhone.trim() : "";
  const businessAddress = typeof body?.businessAddress === "string" ? body.businessAddress.trim() : "";

  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: "Enter a valid customer email address." };
  if (!businessName || businessName.length > 120) return { error: "Business name is required and must be 120 characters or fewer." };
  if (contactPhone.length > 30) return { error: "Contact number must be 30 characters or fewer." };
  if (businessAddress.length > 240) return { error: "Business address must be 240 characters or fewer." };

  return { value: { email, businessName, contactPhone, businessAddress } };
}

router.get("/managers", async (req, res, next) => {
  try {
    await getAdminSession(req);

    const usersCollection = getDB().collection("user");
    const query = paginationQuery(req.query);
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status : "all";
    const conditions = [{ role: "manager" }];
    const profileCollection = getCollection("managerProfiles");

    const inactiveProfiles = await profileCollection.find({ isActive: false }, { projection: { userId: 1 } }).toArray();
    const inactiveProfileIds = inactiveProfiles.flatMap((profile) => managerIdentifiers(profile.userId));

    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      const matchingProfiles = await profileCollection.find(
        { $or: [{ businessName: expression }, { companyName: expression }, { contactEmail: expression }, { contactPhone: expression }] },
        { projection: { userId: 1 } },
      ).toArray();
      const profileUserIds = matchingProfiles.flatMap((profile) => managerIdentifiers(profile.userId));
      conditions.push({ $or: [{ name: expression }, { email: expression }, ...(profileUserIds.length ? [{ id: { $in: profileUserIds } }, { _id: { $in: profileUserIds } }] : [])] });
    }

    if (status === "inactive") {
      conditions.push({ $or: [{ isActive: false }, ...(inactiveProfileIds.length ? [{ id: { $in: inactiveProfileIds } }, { _id: { $in: inactiveProfileIds } }] : [])] });
    } else if (status === "active") {
      conditions.push({ isActive: { $ne: false } });
      if (inactiveProfileIds.length) conditions.push({ id: { $nin: inactiveProfileIds } });
    }

    const filter = conditions.length === 1 ? conditions[0] : { $and: conditions };
    const [allManagers, totalManagers, totalMatching] = await Promise.all([
      usersCollection.find({ role: "manager" }, { projection: { id: 1, _id: 1, isActive: 1 } }).toArray(),
      usersCollection.countDocuments({ role: "manager" }),
      usersCollection.countDocuments(filter),
    ]);
    const allManagerProfiles = await getProfilesForUsers(allManagers);
    const activeManagers = allManagers.filter((user) => managerStatus(user, allManagerProfiles.get(toPlainId(user.id || user._id))) === "active").length;
    const totalPages = totalMatching === 0 ? 0 : Math.ceil(totalMatching / query.limit);
    const currentPage = totalPages === 0 ? 1 : Math.min(query.page, totalPages);
    const users = await usersCollection.find(filter, { projection: { id: 1, _id: 1, name: 1, email: 1, image: 1, phone: 1, isActive: 1, createdAt: 1 } }).sort({ createdAt: -1, _id: -1 }).skip((currentPage - 1) * query.limit).limit(query.limit).toArray();
    const profiles = await getProfilesForUsers(users);

    return res.status(200).json({
      data: users.map((user) => serializeManager(user, profiles.get(toPlainId(user.id || user._id)))),
      stats: { totalManagers, activeManagers, inactiveManagers: totalManagers - activeManagers },
      pagination: { totalManagers: totalMatching, currentPage, totalPages, limit: query.limit },
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/managers", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const validation = readManagerInput(req.body);
    if (validation.error) return res.status(400).json({ message: validation.error });

    const usersCollection = getDB().collection("user");
    const user = await usersCollection.findOne({ email: new RegExp(`^${escapeRegex(validation.value.email)}$`, "i") });
    if (!user) return res.status(404).json({ message: "No user was found with that email address." });
    if ((user.role || "customer").toLowerCase() !== "customer") return res.status(409).json({ message: "Only customer accounts can be authorized as managers." });

    const now = new Date();
    await usersCollection.updateOne({ _id: user._id }, { $set: { role: "manager", updatedAt: now } });
    const profileCollection = getCollection("managerProfiles");
    await profileCollection.updateOne(
      { userId: user.id || toPlainId(user._id) },
      { $set: { businessName: validation.value.businessName, contactPhone: validation.value.contactPhone, businessAddress: validation.value.businessAddress, isActive: true, updatedAt: now }, $setOnInsert: { userId: user.id || toPlainId(user._id), createdAt: now } },
      { upsert: true },
    );

    const updatedUser = { ...user, role: "manager" };
    const profile = await profileCollection.findOne({ userId: user.id || toPlainId(user._id) });
    return res.status(201).json({ message: "Manager authorized successfully.", data: serializeManager(updatedUser, profile) });
  } catch (error) {
    return next(error);
  }
});

router.patch("/managers/:id/status", async (req, res, next) => {
  try {
    await getAdminSession(req);
    if (typeof req.body?.isActive !== "boolean") return res.status(400).json({ message: "isActive must be a boolean." });

    const usersCollection = getDB().collection("user");
    const user = await usersCollection.findOne({ ...managerUserQuery(req.params.id), role: "manager" });
    if (!user) return res.status(404).json({ message: "Manager account not found." });

    const now = new Date();
    await usersCollection.updateOne({ _id: user._id }, { $set: { isActive: req.body.isActive, updatedAt: now } });
    const profileCollection = getCollection("managerProfiles");
    await profileCollection.updateOne(
      { userId: user.id || toPlainId(user._id) },
      { $set: { isActive: req.body.isActive, updatedAt: now }, $setOnInsert: { userId: user.id || toPlainId(user._id), createdAt: now } },
      { upsert: true },
    );

    const profile = await profileCollection.findOne({ userId: user.id || toPlainId(user._id) });
    return res.status(200).json({ message: `Manager ${req.body.isActive ? "activated" : "deactivated"} successfully.`, data: serializeManager({ ...user, isActive: req.body.isActive }, profile) });
  } catch (error) {
    return next(error);
  }
});

export default router;
