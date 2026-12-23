import express from "express";
import { getCollection } from "../config/collections.js";

const router = express.Router();

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function serializePackage(packageDocument, categoryName) {
  return {
    _id: toPlainId(packageDocument._id),
    categoryId: toPlainId(packageDocument.categoryId),
    category: categoryName || "Uncategorized",
    name: packageDocument.name,
    description: packageDocument.description || "",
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

router.get("/packages", async (req, res, next) => {
  try {
    const packagesCollection = getCollection("packages");
    const categoriesCollection = getCollection("categories");
    const filter = { isActive: { $ne: false } };
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const categoryName = typeof req.query.category === "string" ? req.query.category.trim() : "";
    const guestRange = typeof req.query.guestRange === "string" ? req.query.guestRange : "";
    const priceRange = typeof req.query.priceRange === "string" ? req.query.priceRange : "";

    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ name: expression }, { description: expression }];
    }

    if (categoryName && categoryName !== "All categories") {
      const category = await categoriesCollection.findOne({
        name: new RegExp(`^${escapeRegex(categoryName)}$`, "i"),
        isActive: { $ne: false },
      });

      if (!category) {
        return res.status(200).json({ data: [] });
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

    if (priceRange === "under1500") {
      filter.pricePerPerson = { $lt: 1500 };
    } else if (priceRange === "above1500") {
      filter.pricePerPerson = { $gte: 1500 };
    }

    const [packageDocuments, categories] = await Promise.all([
      packagesCollection
        .find(filter, {
          projection: {
            categoryId: 1,
            name: 1,
            description: 1,
            image: 1,
            pricePerPerson: 1,
            minGuests: 1,
            menuItems: 1,
          },
        })
        .sort({ isFeatured: -1, createdAt: -1, _id: 1 })
        .limit(100)
        .toArray(),
      categoriesCollection
        .find({ isActive: { $ne: false } }, { projection: { name: 1 } })
        .toArray(),
    ]);

    const categoryNames = new Map(categories.map((category) => [toPlainId(category._id), category.name]));

    return res.status(200).json({
      data: packageDocuments.map((packageDocument) =>
        serializePackage(packageDocument, categoryNames.get(toPlainId(packageDocument.categoryId))),
      ),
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
