import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getDB } from "../config/db.js";
import { getVerifiedPublicReviews, identifierValues, summarizeReviews } from "../lib/public-reviews.js";

const router = express.Router();
const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 100;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function toPositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function getPackageSort(sortValue) {
  const sorts = {
    featured: { isFeatured: -1, createdAt: -1, _id: 1 },
    newest: { createdAt: -1, _id: -1 },
    priceAsc: { pricePerPerson: 1, _id: 1 },
    priceDesc: { pricePerPerson: -1, _id: 1 },
    nameAsc: { name: 1, _id: 1 },
  };

  return sorts[sortValue] || sorts.featured;
}

function serializePackage(packageDocument, categoryName) {
  return {
    _id: toPlainId(packageDocument._id),
    categoryId: toPlainId(packageDocument.categoryId),
    category: categoryName || "Uncategorized",
    name: packageDocument.name,
    description: packageDocument.description || "",
    additionalInfo: packageDocument.additionalInfo || "",
    image: packageDocument.image || "",
    pricePerPerson: packageDocument.pricePerPerson,
    minGuests: packageDocument.minGuests || null,
    menuItems: Array.isArray(packageDocument.menuItems)
      ? packageDocument.menuItems.map((item) => ({
          ...item,
          _id: toPlainId(item._id),
        }))
      : [],
  };
}

async function getCategoryMap(categoriesCollection) {
  const categories = await categoriesCollection
    .find({ isActive: { $ne: false } }, { projection: { name: 1 } })
    .toArray();

  return new Map(categories.map((category) => [toPlainId(category._id), category.name]));
}

function packageProjection() {
  return {
    categoryId: 1,
    managerId: 1,
    name: 1,
    description: 1,
    additionalInfo: 1,
    image: 1,
    pricePerPerson: 1,
    minGuests: 1,
    menuItems: 1,
  };
}

async function getPackageManagerInfo(managerId) {
  const managerIds = identifierValues(managerId);
  if (!managerIds.length) return null;
  const plainManagerIds = managerIds.map(toPlainId);

  const [managerProfile, managerUser] = await Promise.all([
    getCollection("managerProfiles").findOne(
      { $or: [{ userId: { $in: managerIds } }, { _id: { $in: managerIds } }] },
      {
        projection: {
          userId: 1,
          businessName: 1,
          companyName: 1,
          businessCategory: 1,
          category: 1,
          businessDescription: 1,
          description: 1,
          businessAddress: 1,
          address: 1,
          businessImage: 1,
          coverImage: 1,
          bannerImage: 1,
          businessLogo: 1,
          image: 1,
          logo: 1,
          contactPhone: 1,
          businessPhone: 1,
          phone: 1,
          contactEmail: 1,
          email: 1,
        },
      },
    ),
    getDB().collection("user").findOne(
      { $or: [{ id: { $in: plainManagerIds } }, { _id: { $in: managerIds } }] },
      { projection: { name: 1, email: 1, phone: 1, image: 1 } },
    ),
  ]);

  if (!managerProfile && !managerUser) return null;
  const profile = managerProfile || {};
  const user = managerUser || {};

  return {
    id: toPlainId(profile.userId || managerId) || null,
    name: user.name || profile.name || profile.managerName || "Catering manager",
    businessName: profile.businessName || profile.companyName || "Catering business",
    businessCategory: profile.businessCategory || profile.category || "Catering & Events",
    businessDescription: profile.businessDescription || profile.description || "",
    businessAddress: profile.businessAddress || profile.address || "",
    businessImage: profile.businessImage || profile.coverImage || profile.bannerImage || profile.businessLogo || null,
    image: user.image || profile.image || profile.logo || null,
    contactPhone: profile.contactPhone || profile.businessPhone || profile.phone || user.phone || null,
    contactEmail: profile.contactEmail || profile.email || user.email || null,
  };
}

async function getPackageReviews(packageId) {
  const reviews = await getVerifiedPublicReviews(
    { packageId: { $in: identifierValues(packageId) } },
    { limit: 12 },
  );
  return { reviews, summary: summarizeReviews(reviews) };
}

router.get("/packages", async (req, res, next) => {
  try {
    const packagesCollection = getCollection("packages");
    const categoriesCollection = getCollection("categories");
    const filter = { isActive: { $ne: false } };
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const categoryName = typeof req.query.category === "string" ? req.query.category.trim() : "";
    const guestRange = typeof req.query.guestRange === "string" ? req.query.guestRange : "";
    const priceRange = typeof req.query.priceRange === "string" ? req.query.priceRange : "";
    const minPrice = Number(req.query.minPrice);
    const maxPrice = Number(req.query.maxPrice);
    const sortValue = typeof req.query.sort === "string" ? req.query.sort : "featured";
    const requestedPage = toPositiveInteger(req.query.page, 1);
    const limit = Math.min(toPositiveInteger(req.query.limit, DEFAULT_LIMIT), MAX_LIMIT);

    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      filter.$or = [
        { name: expression },
        { description: expression },
        { "menuItems.name": expression },
      ];
    }

    if (categoryName && categoryName !== "All categories") {
      const category = await categoriesCollection.findOne({
        name: new RegExp(`^${escapeRegex(categoryName)}$`, "i"),
        isActive: { $ne: false },
      });

      if (!category) {
        return res.status(200).json({
          data: [],
          totalPackages: 0,
          currentPage: 1,
          totalPages: 0,
          limit,
          pagination: { totalPackages: 0, currentPage: 1, totalPages: 0, limit },
        });
      }

      filter.categoryId = category._id;
    }

    if (guestRange === "under25") {
      filter.minGuests = { $lte: 25 };
    } else if (guestRange === "25to75") {
      filter.minGuests = { $gt: 25, $lte: 75 };
    } else if (guestRange === "above75") {
      filter.minGuests = { $gt: 75 };
    }

    if (Number.isFinite(minPrice) || Number.isFinite(maxPrice)) {
      filter.pricePerPerson = {};
      if (Number.isFinite(minPrice) && minPrice >= 0) filter.pricePerPerson.$gte = minPrice;
      if (Number.isFinite(maxPrice) && maxPrice >= 0) filter.pricePerPerson.$lte = maxPrice;
    } else if (priceRange === "under1500") {
      filter.pricePerPerson = { $lt: 1500 };
    } else if (priceRange === "above1500") {
      filter.pricePerPerson = { $gte: 1500 };
    }

    const totalPackages = await packagesCollection.countDocuments(filter);
    const totalPages = totalPackages === 0 ? 0 : Math.ceil(totalPackages / limit);
    const currentPage = totalPages === 0 ? 1 : Math.min(requestedPage, totalPages);
    const skip = (currentPage - 1) * limit;

    const [packageDocuments, categoryMap] = await Promise.all([
      packagesCollection
        .find(filter, { projection: packageProjection() })
        .sort(getPackageSort(sortValue))
        .skip(skip)
        .limit(limit)
        .toArray(),
      getCategoryMap(categoriesCollection),
    ]);

    return res.status(200).json({
      data: packageDocuments.map((packageDocument) =>
        serializePackage(packageDocument, categoryMap.get(toPlainId(packageDocument.categoryId))),
      ),
      totalPackages,
      currentPage,
      totalPages,
      limit,
      pagination: { totalPackages, currentPage, totalPages, limit },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/packages/:id", async (req, res, next) => {
  try {
    const packagesCollection = getCollection("packages");
    const categoriesCollection = getCollection("categories");
    const id = req.params.id;
    const idQuery = ObjectId.isValid(id)
      ? { $or: [{ _id: new ObjectId(id) }, { _id: id }] }
      : { _id: id };
    const packageDocument = await packagesCollection.findOne({
      $and: [{ isActive: { $ne: false } }, idQuery],
    }, { projection: packageProjection() });

    if (!packageDocument) {
      return res.status(404).json({ message: "Package not found." });
    }

    const [categoryMap, manager, reviewData] = await Promise.all([
      getCategoryMap(categoriesCollection),
      getPackageManagerInfo(packageDocument.managerId),
      getPackageReviews(packageDocument._id),
    ]);
    return res.status(200).json({
      data: {
        ...serializePackage(packageDocument, categoryMap.get(toPlainId(packageDocument.categoryId))),
        manager,
        reviews: reviewData.reviews,
        reviewSummary: reviewData.summary,
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/categories", async (req, res, next) => {
  try {
    const categories = await getCollection("categories")
      .find({ isActive: { $ne: false } }, { projection: { name: 1, description: 1, image: 1 } })
      .sort({ name: 1 })
      .toArray();

    return res.status(200).json({
      data: categories.map((category) => ({
        _id: toPlainId(category._id),
        name: category.name,
        description: category.description || "",
        image: category.image || "",
      })),
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
