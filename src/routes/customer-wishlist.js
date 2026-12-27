import express from "express";
import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";
import { getTrustedSession } from "../middleware/auth.js";
import { identifierValues } from "../lib/public-reviews.js";

const router = express.Router();

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

function createWishlistError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function getCustomerSession(req) {
  const session = getTrustedSession(req);

  if (!session?.user) {
    throw createWishlistError(401, "You must be signed in to manage your wishlist.");
  }

  const role = session.user.role || "customer";
  if (role !== "customer") {
    throw createWishlistError(403, "This wishlist is available for customer accounts only.");
  }

  return session;
}

function readPackageId(value) {
  const packageId = typeof value === "string" ? value.trim() : "";
  if (!packageId || packageId.length > 100) {
    throw createWishlistError(400, "A valid package ID is required.");
  }

  return packageId;
}

function packageQuery(packageId) {
  return ObjectId.isValid(packageId)
    ? { $or: [{ _id: new ObjectId(packageId) }, { _id: packageId }] }
    : { _id: packageId };
}

function serializeWishlistPackage(packageDocument, categoryName) {
  return {
    _id: toPlainId(packageDocument._id),
    categoryId: toPlainId(packageDocument.categoryId),
    category: categoryName || "Uncategorized",
    name: packageDocument.name,
    description: packageDocument.description || "",
    additionalInfo: packageDocument.additionalInfo || "",
    image: packageDocument.image || "",
    pricePerPerson: Number(packageDocument.pricePerPerson) || 0,
    minGuests: Number(packageDocument.minGuests) || null,
    menuItems: Array.isArray(packageDocument.menuItems)
      ? packageDocument.menuItems.map((item) => ({
          ...item,
          _id: toPlainId(item._id),
        }))
      : [],
    isAvailable: packageDocument.isActive !== false,
  };
}

router.get("/wishlist", async (req, res, next) => {
  try {
    const session = getCustomerSession(req);
    const wishlistsCollection = getCollection("wishlists");
    const packagesCollection = getCollection("packages");
    const wishlistDocuments = await wishlistsCollection
      .find({ userId: session.user.id })
      .sort({ createdAt: -1, _id: -1 })
      .toArray();

    const packageIds = [...new Set(wishlistDocuments.map((item) => toPlainId(item.packageId)).filter(Boolean))];
    const packageDocuments = packageIds.length
      ? await packagesCollection.find({ _id: { $in: packageIds.flatMap(identifierValues) } }).toArray()
      : [];
    const categoryIds = [...new Set(packageDocuments.map((item) => toPlainId(item.categoryId)).filter(Boolean))];
    const categoryDocuments = categoryIds.length
      ? await getCollection("categories").find({ _id: { $in: categoryIds.flatMap(identifierValues) } }, { projection: { name: 1 } }).toArray()
      : [];
    const categoryMap = new Map(categoryDocuments.map((category) => [toPlainId(category._id), category.name]));
    const packageMap = new Map(packageDocuments.map((packageDocument) => [toPlainId(packageDocument._id), packageDocument]));

    const items = wishlistDocuments.map((wishlistDocument) => {
      const packageId = toPlainId(wishlistDocument.packageId);
      const packageDocument = packageMap.get(packageId);
      return {
        _id: toPlainId(wishlistDocument._id),
        packageId,
        createdAt: wishlistDocument.createdAt || null,
        package: packageDocument
          ? serializeWishlistPackage(packageDocument, categoryMap.get(toPlainId(packageDocument.categoryId)))
          : null,
      };
    });

    return res.status(200).json({
      data: items,
      totalItems: items.length,
      packageIds: items.map((item) => item.packageId),
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/wishlist", async (req, res, next) => {
  try {
    const session = getCustomerSession(req);
    const packageId = readPackageId(req.body?.packageId);
    const packagesCollection = getCollection("packages");
    const packageDocument = await packagesCollection.findOne(
      { $and: [{ isActive: { $ne: false } }, packageQuery(packageId)] },
      { projection: { _id: 1 } },
    );

    if (!packageDocument) {
      return res.status(404).json({ message: "The selected package is unavailable." });
    }

    const canonicalPackageId = toPlainId(packageDocument._id);
    const wishlistsCollection = getCollection("wishlists");
    const existingItem = await wishlistsCollection.findOne({
      userId: session.user.id,
      packageId: canonicalPackageId,
    });

    if (existingItem) {
      return res.status(200).json({
        success: true,
        alreadyExists: true,
        message: "This package is already in your wishlist.",
        data: {
          _id: toPlainId(existingItem._id),
          packageId: canonicalPackageId,
          createdAt: existingItem.createdAt || null,
        },
      });
    }

    const now = new Date();
    const wishlistDocument = {
      userId: session.user.id,
      packageId: canonicalPackageId,
      createdAt: now,
      updatedAt: now,
    };

    try {
      const result = await wishlistsCollection.insertOne(wishlistDocument);
      return res.status(201).json({
        success: true,
        message: "Package added to your wishlist.",
        data: {
          _id: toPlainId(result.insertedId),
          packageId: canonicalPackageId,
          createdAt: now,
        },
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      return res.status(200).json({
        success: true,
        alreadyExists: true,
        message: "This package is already in your wishlist.",
        data: { packageId: canonicalPackageId, createdAt: null },
      });
    }
  } catch (error) {
    return next(error);
  }
});

router.delete("/wishlist/:packageId", async (req, res, next) => {
  try {
    const session = getCustomerSession(req);
    const packageId = readPackageId(req.params.packageId);
    const result = await getCollection("wishlists").deleteOne({
      userId: session.user.id,
      packageId,
    });

    if (!result.deletedCount) {
      return res.status(404).json({ message: "This package is not in your wishlist." });
    }

    return res.status(200).json({
      success: true,
      message: "Package removed from your wishlist.",
      data: { packageId },
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
