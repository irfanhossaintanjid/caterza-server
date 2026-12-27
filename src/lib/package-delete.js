import { ObjectId } from "mongodb";
import { getCollection } from "../config/collections.js";

function toPlainId(value) {
  return value?.toString?.() ?? value;
}

export function packageReferenceValues(value) {
  const plainId = toPlainId(value);
  if (!plainId) return [];
  return ObjectId.isValid(plainId) ? [plainId, new ObjectId(plainId)] : [plainId];
}

/**
 * Existing bookings keep a packageSnapshot and reference the package by id.
 * Deleting a package that any booking points at would break booking history,
 * so callers must block deletion in that case.
 */
export async function packageHasBookings(packageId) {
  const references = packageReferenceValues(packageId);
  if (!references.length) return false;

  const snapshotReferences = references.map((value) => toPlainId(value));
  const booking = await getCollection("bookings").findOne(
    {
      $or: [
        { packageId: { $in: references } },
        { "packageSnapshot.packageId": { $in: snapshotReferences } },
      ],
    },
    { projection: { _id: 1 } },
  );

  return Boolean(booking);
}

export const PACKAGE_HAS_BOOKINGS_MESSAGE =
  "This package has existing bookings and cannot be deleted. Set it inactive instead to keep booking history intact.";
