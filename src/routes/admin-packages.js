import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getDB } from "../config/db.js";
import { getAdminSession } from "./admin-auth.js";
import { validatePackageInput } from "../lib/package-input.js";
import { PACKAGE_HAS_BOOKINGS_MESSAGE, packageHasBookings } from "../lib/package-delete.js";

const router = express.Router();
const MAX_PAGE_LIMIT = 50;
const PACKAGE_PROJECTION = {
  _id: 1,
  categoryId: 1,
  managerId: 1,
  name: 1,
  description: 1,
  additionalInfo: 1,
  image: 1,
  pricePerPerson: 1,
  minGuests: 1,
  menuItems: 1,
  isActive: 1,
  createdAt: 1,
  updatedAt: 1,
};

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function identifiers(value) {
  const plainId = toPlainId(value);
  if (!plainId) return [];
  return ObjectId.isValid(plainId) ? [plainId, new ObjectId(plainId)] : [plainId];
}

function packageIdQuery(id) {
  const values = identifiers(id);
  return values.length ? { $or: [{ _id: { $in: values } }] } : { _id: id };
}

function paginationQuery(query) {
  const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 5, 1), MAX_PAGE_LIMIT);
  return { page, limit };
}

function serializeMenuItem(item) {
  return {
    id: toPlainId(item?._id),
    name: typeof item?.name === "string" ? item.name : "Menu item",
    description: typeof item?.description === "string" ? item.description : "",
    category: typeof item?.category === "string" ? item.category : "",
    image: typeof item?.image === "string" ? item.image : "",
  };
}

function serializePackage(packageDocument, categoryMap, managerMap) {
  const categoryId = toPlainId(packageDocument.categoryId);
  const managerId = toPlainId(packageDocument.managerId);
  const manager = managerMap.get(managerId) || {
    id: managerId || "",
    name: "Unassigned manager",
    email: "",
    businessName: "Business profile pending",
    image: null,
  };

  return {
    id: toPlainId(packageDocument._id),
    name: packageDocument.name || "Untitled package",
    description: packageDocument.description || "",
    additionalInfo: packageDocument.additionalInfo || "",
    image: packageDocument.image || "",
    categoryId,
    category: categoryMap.get(categoryId) || "Uncategorized",
    manager,
    pricePerPerson: Number(packageDocument.pricePerPerson) || 0,
    minGuests: Number(packageDocument.minGuests) || null,
    menuItemCount: Array.isArray(packageDocument.menuItems) ? packageDocument.menuItems.length : 0,
    menuItems: Array.isArray(packageDocument.menuItems) ? packageDocument.menuItems.map(serializeMenuItem) : [],
    isActive: packageDocument.isActive !== false,
    createdAt: packageDocument.createdAt || null,
    updatedAt: packageDocument.updatedAt || null,
  };
}

async function getManagerData(usersCollection, profilesCollection, managerIds = []) {
  const filter = managerIds.length
    ? { role: "manager", $or: managerIds.flatMap((id) => [{ id }, { _id: id }]) }
    : { role: "manager" };
  const users = await usersCollection.find(
    filter,
    { projection: { _id: 1, id: 1, name: 1, email: 1, image: 1 } },
  ).toArray();
  const userIdentifiers = users.flatMap((user) => identifiers(user.id || user._id));
  const profiles = userIdentifiers.length
    ? await profilesCollection.find(
      { $or: [{ userId: { $in: userIdentifiers } }, { _id: { $in: userIdentifiers } }] },
      { projection: { userId: 1, _id: 1, businessName: 1, companyName: 1, image: 1, logo: 1 } },
    ).toArray()
    : [];
  const profilesById = new Map();
  for (const profile of profiles) {
    for (const id of [profile.userId, profile._id].filter(Boolean)) profilesById.set(toPlainId(id), profile);
  }
  const managerMap = new Map();
  const managers = users.map((user) => {
    const id = user.id || toPlainId(user._id);
    const profile = profilesById.get(toPlainId(id));
    const manager = {
      id: toPlainId(id),
      name: user.name || "Manager",
      email: user.email || "",
      businessName: profile?.businessName || profile?.companyName || "Business profile pending",
      image: user.image || profile?.image || profile?.logo || null,
    };
    managerMap.set(toPlainId(id), manager);
    if (user._id) managerMap.set(toPlainId(user._id), manager);
    return manager;
  });
  return { managerMap, managers };
}

router.get("/packages", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const packagesCollection = getCollection("packages");
    const categoriesCollection = getCollection("categories");
    const profilesCollection = getCollection("managerProfiles");
    const usersCollection = getDB().collection("user");
    const { page, limit } = paginationQuery(req.query);
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const category = typeof req.query.category === "string" ? req.query.category.trim() : "all";
    const manager = typeof req.query.manager === "string" ? req.query.manager.trim() : "all";
    const visibility = typeof req.query.visibility === "string" ? req.query.visibility : "all";
    const sortValue = typeof req.query.sort === "string" ? req.query.sort : "default";
    const conditions = [];

    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      conditions.push({ $or: [{ name: expression }, { description: expression }, { "menuItems.name": expression }] });
    }
    if (visibility === "active") conditions.push({ isActive: { $ne: false } });
    if (visibility === "inactive") conditions.push({ isActive: false });
    if (category && category !== "all") conditions.push({ categoryId: { $in: identifiers(category) } });
    if (manager && manager !== "all") conditions.push({ managerId: { $in: identifiers(manager) } });

    const filter = conditions.length === 0 ? {} : conditions.length === 1 ? conditions[0] : { $and: conditions };
    const sort = sortValue === "priceAsc"
      ? { pricePerPerson: 1, _id: 1 }
      : sortValue === "priceDesc"
        ? { pricePerPerson: -1, _id: -1 }
        : { createdAt: -1, _id: -1 };

    const allPackagesFilter = {};
    const [totalPackages, activePackages, packageCount, categoryDocuments, managerData] = await Promise.all([
      packagesCollection.countDocuments(allPackagesFilter),
      packagesCollection.countDocuments({ isActive: { $ne: false } }),
      packagesCollection.countDocuments(filter),
      categoriesCollection.find({ isActive: { $ne: false } }, { projection: { _id: 1, name: 1 } }).sort({ name: 1 }).toArray(),
      getManagerData(usersCollection, profilesCollection),
    ]);
    const totalPages = packageCount === 0 ? 0 : Math.ceil(packageCount / limit);
    const currentPage = totalPages === 0 ? 1 : Math.min(page, totalPages);
    const packageDocuments = await packagesCollection.find(filter, { projection: PACKAGE_PROJECTION })
      .sort(sort)
      .skip((currentPage - 1) * limit)
      .limit(limit)
      .toArray();
    const categoryMap = new Map(categoryDocuments.map((item) => [toPlainId(item._id), item.name]));

    return res.status(200).json({
      data: packageDocuments.map((item) => serializePackage(item, categoryMap, managerData.managerMap)),
      stats: { totalPackages, activePackages, inactivePackages: totalPackages - activePackages },
      filters: {
        categories: categoryDocuments.map((item) => ({ id: toPlainId(item._id), name: item.name })),
        managers: managerData.managers.map((item) => ({ id: item.id, name: item.name, businessName: item.businessName })),
      },
      pagination: { totalPackages: packageCount, currentPage, totalPages, limit },
    });
  } catch (error) {
    return next(error);
  }
});

router.patch("/packages/:id/visibility", async (req, res, next) => {
  try {
    await getAdminSession(req);
    if (typeof req.body?.isActive !== "boolean") return res.status(400).json({ message: "isActive must be a boolean." });

    const packagesCollection = getCollection("packages");
    const result = await packagesCollection.updateOne(
      packageIdQuery(req.params.id),
      { $set: { isActive: req.body.isActive, updatedAt: new Date() } },
    );
    if (!result.matchedCount) return res.status(404).json({ message: "Package not found." });

    return res.status(200).json({ message: `Package ${req.body.isActive ? "activated" : "set inactive"} successfully.` });
  } catch (error) {
    return next(error);
  }
});

router.patch("/packages/:id", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const validation = validatePackageInput(req.body);
    if (validation.error) return res.status(400).json({ message: validation.error });

    const packagesCollection = getCollection("packages");
    const existingPackage = await packagesCollection.findOne(packageIdQuery(req.params.id), { projection: { _id: 1, managerId: 1 } });
    if (!existingPackage) return res.status(404).json({ message: "Package not found." });

    const categoriesCollection = getCollection("categories");
    const category = await categoriesCollection.findOne({
      _id: { $in: identifiers(validation.value.categoryId) },
      isActive: { $ne: false },
    }, { projection: { name: 1 } });
    if (!category) return res.status(400).json({ message: "The selected category is not available." });

    await packagesCollection.updateOne(
      { _id: existingPackage._id },
      { $set: { ...validation.value, updatedAt: new Date() } },
    );

    const updatedPackage = await packagesCollection.findOne({ _id: existingPackage._id }, { projection: PACKAGE_PROJECTION });
    const managerData = await getManagerData(getDB().collection("user"), getCollection("managerProfiles"), [toPlainId(existingPackage.managerId)].filter(Boolean));
    const categoryMap = new Map([[toPlainId(validation.value.categoryId), category.name]]);

    return res.status(200).json({
      message: "Package updated successfully.",
      data: serializePackage(updatedPackage, categoryMap, managerData.managerMap),
    });
  } catch (error) {
    return next(error);
  }
});

router.delete("/packages/:id", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const packagesCollection = getCollection("packages");
    const existingPackage = await packagesCollection.findOne(packageIdQuery(req.params.id), { projection: { _id: 1 } });
    if (!existingPackage) return res.status(404).json({ message: "Package not found." });

    if (await packageHasBookings(existingPackage._id)) {
      return res.status(409).json({ message: PACKAGE_HAS_BOOKINGS_MESSAGE });
    }

    const result = await packagesCollection.deleteOne({ _id: existingPackage._id });
    if (!result.deletedCount) return res.status(404).json({ message: "Package not found." });

    return res.status(200).json({ message: "Package deleted successfully." });
  } catch (error) {
    return next(error);
  }
});

export default router;
