import express from "express";
import { getVerifiedPublicReviews } from "../lib/public-reviews.js";

const router = express.Router();

router.get("/reviews/featured", async (req, res, next) => {
  try {
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Math.min(Math.max(Number.isInteger(requestedLimit) && requestedLimit > 0 ? requestedLimit : 6, 1), 12);
    const reviews = await getVerifiedPublicReviews({ rating: { $gte: 4 } }, { limit });
    return res.status(200).json({ data: reviews });
  } catch (error) {
    return next(error);
  }
});

export default router;
