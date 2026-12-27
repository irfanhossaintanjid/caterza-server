import { ObjectId } from "mongodb";

const MAX_MENU_ITEMS = 30;
const MAX_MENU_ITEM_IMAGE_URL = 2048;

function isValidHttpUrl(value) {
  return typeof value === "string" && value.length <= MAX_MENU_ITEM_IMAGE_URL && /^https?:\/\//i.test(value);
}

export function normalizeMenuItems(menuItems) {
  if (!Array.isArray(menuItems)) return [];

  return menuItems
    .filter((item) => item && typeof item.name === "string" && item.name.trim())
    .map((item) => {
      const image = typeof item.image === "string" ? item.image.trim() : "";
      return {
        name: item.name.trim(),
        description: typeof item.description === "string" ? item.description.trim() : "",
        category: typeof item.category === "string" ? item.category.trim() : "",
        ...(image ? { image } : {}),
      };
    });
}

export function validatePackageInput(body) {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const description = typeof body?.description === "string" ? body.description.trim() : "";
  const image = typeof body?.image === "string" ? body.image.trim() : "";
  const categoryId = typeof body?.categoryId === "string" ? body.categoryId.trim() : "";
  const pricePerPerson = Number(body?.pricePerPerson);
  const minGuests = Number(body?.minGuests);
  const menuItems = normalizeMenuItems(body?.menuItems);
  const isActive = typeof body?.isActive === "boolean" ? body.isActive : undefined;
  const additionalInfo = typeof body?.additionalInfo === "string" ? body.additionalInfo.trim() : undefined;

  if (!name || name.length > 120) return { error: "Package name is required and must be 120 characters or fewer." };
  if (!description || description.length > 1000) return { error: "Package description is required and must be 1,000 characters or fewer." };
  if (additionalInfo && additionalInfo.length > 1000) return { error: "Additional package information must be 1,000 characters or fewer." };
  if (image && !/^https?:\/\//i.test(image)) return { error: "Package image must be a valid http or https URL." };
  if (!categoryId) return { error: "A catering category is required." };
  if (!Number.isFinite(pricePerPerson) || pricePerPerson <= 0) return { error: "Price per person must be greater than zero." };
  if (!Number.isInteger(minGuests) || minGuests <= 0) return { error: "Minimum guest count must be a positive whole number." };
  if (menuItems.length > MAX_MENU_ITEMS) return { error: "A package can contain up to 30 menu items." };
  if (menuItems.some((item) => item.image && !isValidHttpUrl(item.image))) {
    return { error: "Menu item images must be valid http or https URLs (2,048 characters or fewer)." };
  }

  return {
    value: {
      name,
      description,
      image,
      categoryId: ObjectId.isValid(categoryId) ? new ObjectId(categoryId) : categoryId,
      pricePerPerson,
      minGuests,
      menuItems,
      ...(additionalInfo === undefined ? {} : { additionalInfo }),
      ...(isActive === undefined ? {} : { isActive }),
    },
  };
}
