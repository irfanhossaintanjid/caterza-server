import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getAdminSession } from "./admin-auth.js";

const router = express.Router();
const MAX_PAGE_LIMIT = 50;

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

function categoryIdQuery(id) {
  const values = identifiers(id);
  return values.length ? { _id: { $in: values } } : { _id: id };
}

function paginationQuery(query) {
  const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 10, 1), MAX_PAGE_LIMIT);
  return { page, limit };
}

function slugify(value) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "category";
}

function readCategoryInput(body, isUpdate = false) {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const description = typeof body?.description === "string" ? body.description.trim() : "";
  const image = typeof body?.image === "string" ? body.image.trim() : "";
  const isActive = typeof body?.isActive === "boolean" ? body.isActive : undefined;

  if (!name || name.length > 100) return { error: "Category name is required and must be 100 characters or fewer." };
  if (description.length > 500) return { error: "Category description must be 500 characters or fewer." };
  if (image && !/^https?:\/\//i.test(image)) return { error: "Category image must be a valid http or https URL." };

  return {
    value: {
      name,
      slug: slugify(name),
      description,
      image,
      ...(isUpdate ? (isActive === undefined ? {} : { isActive }) : { isActive: isActive ?? true }),
    },
  };
}

function serializeCategory(category, packageCount) {
  return {
    id: toPlainId(category._id),
    name: category.name || "Unnamed category",
    slug: category.slug || slugify(category.name || "category"),
    description: category.description || "",
    image: category.image || "",
    packageCount,
    isActive: category.isActive !== false,
    createdAt: category.createdAt || null,
    updatedAt: category.updatedAt || null,
  };
}

async function getPackageCounts(packageCollection, categories) {
  if (!categories.length) return new Map();

  const counts = await packageCollection.aggregate([
    { $group: { _id: "$categoryId", count: { $sum: 1 } } },
  ]).toArray();
  const countMap = new Map();
  for (const count of counts) countMap.set(toPlainId(count._id), count.count);
  return countMap;
}

router.get("/categories", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const categoriesCollection = getCollection("categories");
    const packagesCollection = getCollection("packages");
    const { page, limit } = paginationQuery(req.query);
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status : "all";
    const conditions = [];

    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      conditions.push({ $or: [{ name: expression }, { description: expression }] });
    }
    if (status === "active") conditions.push({ isActive: { $ne: false } });
    if (status === "inactive") conditions.push({ isActive: false });

    const filter = conditions.length === 0 ? {} : conditions.length === 1 ? conditions[0] : { $and: conditions };
    const totalCategories = await categoriesCollection.countDocuments(filter);
    const totalPages = totalCategories === 0 ? 0 : Math.ceil(totalCategories / limit);
    const currentPage = totalPages === 0 ? 1 : Math.min(page, totalPages);
    const categories = await categoriesCollection.find(filter, { projection: { name: 1, slug: 1, description: 1, image: 1, isActive: 1, createdAt: 1, updatedAt: 1 } })
      .sort({ name: 1, _id: 1 })
      .skip((currentPage - 1) * limit)
      .limit(limit)
      .toArray();
    const packageCounts = await getPackageCounts(packagesCollection, categories);
    const [allCount, activeCount] = await Promise.all([
      categoriesCollection.countDocuments({}),
      categoriesCollection.countDocuments({ isActive: { $ne: false } }),
    ]);

    return res.status(200).json({
      data: categories.map((category) => serializeCategory(category, packageCounts.get(toPlainId(category._id)) || 0)),
      stats: { totalCategories: allCount, activeCategories: activeCount, inactiveCategories: allCount - activeCount },
      pagination: { totalCategories, currentPage, totalPages, limit },
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/categories", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const validation = readCategoryInput(req.body);
    if (validation.error) return res.status(400).json({ message: validation.error });

    const categoriesCollection = getCollection("categories");
    const duplicate = await categoriesCollection.findOne({
      $or: [
        { slug: validation.value.slug },
        { name: new RegExp(`^${escapeRegex(validation.value.name)}$`, "i") },
      ],
    });
    if (duplicate) return res.status(409).json({ message: "A category with this name already exists." });

    const now = new Date();
    const category = { ...validation.value, createdAt: now, updatedAt: now };
    const result = await categoriesCollection.insertOne(category);
    return res.status(201).json({ message: "Category created successfully.", data: serializeCategory({ ...category, _id: result.insertedId }, 0) });
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ message: "A category with this name already exists." });
    return next(error);
  }
});

router.patch("/categories/:id", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const validation = readCategoryInput(req.body, true);
    if (validation.error) return res.status(400).json({ message: validation.error });

    const categoriesCollection = getCollection("categories");
    const category = await categoriesCollection.findOne(categoryIdQuery(req.params.id));
    if (!category) return res.status(404).json({ message: "Category not found." });
    const duplicate = await categoriesCollection.findOne({
      _id: { $ne: category._id },
      $or: [
        { slug: validation.value.slug },
        { name: new RegExp(`^${escapeRegex(validation.value.name)}$`, "i") },
      ],
    });
    if (duplicate) return res.status(409).json({ message: "A category with this name already exists." });

    await categoriesCollection.updateOne(categoryIdQuery(req.params.id), { $set: { ...validation.value, updatedAt: new Date() } });
    const updated = await categoriesCollection.findOne(categoryIdQuery(req.params.id));
    const packageCount = await getCollection("packages").countDocuments({ categoryId: { $in: identifiers(req.params.id) } });
    return res.status(200).json({ message: "Category updated successfully.", data: serializeCategory(updated, packageCount) });
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ message: "A category with this name already exists." });
    return next(error);
  }
});

router.delete("/categories/:id", async (req, res, next) => {
  try {
    await getAdminSession(req);
    const categoriesCollection = getCollection("categories");
    const category = await categoriesCollection.findOne(categoryIdQuery(req.params.id));
    if (!category) return res.status(404).json({ message: "Category not found." });
    const packageCount = await getCollection("packages").countDocuments({ categoryId: { $in: identifiers(req.params.id) } });
    if (packageCount > 0) return res.status(409).json({ message: "This category is used by existing packages. Set it inactive instead of deleting it." });

    await categoriesCollection.deleteOne(categoryIdQuery(req.params.id));
    return res.status(200).json({ message: "Category deleted successfully." });
  } catch (error) {
    return next(error);
  }
});

export default router;
