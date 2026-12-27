import { getDB } from "./db.js";

export const COLLECTION_NAMES = Object.freeze({
  user: "user",
  managerProfiles: "managerProfiles",
  categories: "categories",
  packages: "packages",
  bookings: "bookings",
  payments: "payments",
  reviews: "reviews",
  notifications: "notifications",
  wishlists: "wishlists",
});

function getCollectionName(collectionKey) {
  const collectionName = COLLECTION_NAMES[collectionKey];

  if (!Object.hasOwn(COLLECTION_NAMES, collectionKey)) {
    throw new Error(`Unknown application collection: ${collectionKey}`);
  }

  return collectionName;
}

export function getCollection(collectionKey) {
  return getDB().collection(getCollectionName(collectionKey));
}

export function getCollections() {
  return Object.freeze(
    Object.fromEntries(
      Object.keys(COLLECTION_NAMES).map((key) => [key, getCollection(key)])
    )
  );
}
