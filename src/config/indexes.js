import { getCollections } from "./collections.js";

export const INDEX_DEFINITIONS = [
  {
    collection: "managerProfiles",
    keys: { userId: 1 },
    options: { unique: true, name: "manager_profiles_user_id_unique" },
  },
  {
    collection: "categories",
    keys: { slug: 1 },
    options: { unique: true, name: "categories_slug_unique" },
  },
  {
    collection: "packages",
    keys: { managerId: 1 },
    options: { name: "packages_manager_id" },
  },
  {
    collection: "packages",
    keys: { categoryId: 1 },
    options: { name: "packages_category_id" },
  },
  {
    collection: "packages",
    keys: { pricePerPerson: 1 },
    options: { name: "packages_price_per_person" },
  },
  {
    collection: "bookings",
    keys: { bookingNumber: 1 },
    options: { unique: true, name: "bookings_number_unique" },
  },
  {
    collection: "bookings",
    keys: { customerId: 1, createdAt: -1 },
    options: { name: "bookings_customer_created_at" },
  },
  {
    collection: "bookings",
    keys: { managerId: 1, bookingStatus: 1 },
    options: { name: "bookings_manager_status" },
  },
  {
    collection: "bookings",
    keys: { eventDate: 1 },
    options: { name: "bookings_event_date" },
  },
  {
    collection: "bookings",
    keys: { customerId: 1, idempotencyKey: 1 },
    options: { unique: true, sparse: true, name: "bookings_customer_idempotency_unique" },
  },
  {
    collection: "payments",
    keys: { transactionId: 1 },
    options: { unique: true, name: "payments_transaction_id_unique" },
  },
  {
    collection: "payments",
    keys: { bookingId: 1 },
    options: { name: "payments_booking_id" },
  },
  {
    collection: "payments",
    keys: { bookingId: 1 },
    options: {
      unique: true,
      partialFilterExpression: { status: { $in: ["paid", "refunded"] } },
      name: "payments_successful_booking_unique",
    },
  },
  {
    collection: "reviews",
    keys: { bookingId: 1 },
    options: { unique: true, name: "reviews_booking_id_unique" },
  },
  {
    collection: "notifications",
    keys: { userId: 1, isRead: 1 },
    options: { name: "notifications_user_read_status" },
  },
  {
    collection: "notifications",
    keys: { dedupeKey: 1 },
    options: { unique: true, sparse: true, name: "notifications_dedupe_key_unique" },
  },
  {
    collection: "wishlists",
    keys: { userId: 1, packageId: 1 },
    options: { unique: true, name: "wishlists_user_package_unique" },
  },
  {
    collection: "wishlists",
    keys: { userId: 1, createdAt: -1 },
    options: { name: "wishlists_user_created_at" },
  },
];

function getKeySignature(keys) {
  return JSON.stringify(Object.entries(keys));
}

function getDefinitionSignature(keys, options) {
  return JSON.stringify({
    keys: Object.entries(keys),
    options,
  });
}

export function validateIndexDefinitions(definitions = INDEX_DEFINITIONS) {
  const namesByCollection = new Map();
  const definitionsByCollection = new Map();

  for (const definition of definitions) {
    const { collection, keys, options = {} } = definition;

    if (!collection || !keys || Object.keys(keys).length === 0) {
      throw new Error("Every index definition must include a collection and keys.");
    }

    const indexName = options.name;
    const keySignature = getKeySignature(keys);
    const definitionSignature = getDefinitionSignature(keys, options);
    const collectionNames = namesByCollection.get(collection) ?? new Map();
    const collectionDefinitions =
      definitionsByCollection.get(collection) ?? new Map();

    if (indexName && collectionNames.has(indexName)) {
      const existingSignature = collectionNames.get(indexName);

      if (existingSignature !== definitionSignature) {
        throw new Error(
          `Conflicting index definitions for ${collection}.${indexName}.`
        );
      }

      throw new Error(`Duplicate index definition for ${collection}.${indexName}.`);
    }

    if (collectionDefinitions.has(definitionSignature)) {
      const existingName = collectionDefinitions.get(definitionSignature);

      throw new Error(
        `Duplicate index definition for ${collection}: ${existingName} and ${
          indexName ?? "unnamed index"
        }.`
      );
    }

    if (indexName) {
      collectionNames.set(indexName, definitionSignature);
    }

    collectionDefinitions.set(
      definitionSignature,
      indexName ?? `index on ${keySignature}`
    );
    namesByCollection.set(collection, collectionNames);
    definitionsByCollection.set(collection, collectionDefinitions);
  }

  return true;
}

validateIndexDefinitions();

export async function initializeIndexes() {
  validateIndexDefinitions();

  const collections = getCollections();
  const initializedIndexes = [];

  for (const { collection, keys, options } of INDEX_DEFINITIONS) {
    const indexName = await collections[collection].createIndex(keys, options);
    initializedIndexes.push({ collection, indexName });
  }

  return initializedIndexes;
}
