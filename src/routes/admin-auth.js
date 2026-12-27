import { getTrustedSession } from "../middleware/auth.js";

export async function getAdminSession(req) {
  const session = getTrustedSession(req);

  if (!session?.user) {
    const error = new Error("You must be signed in to view the admin dashboard.");
    error.statusCode = 401;
    throw error;
  }

  if ((session.user.role || "customer").toLowerCase() !== "admin") {
    const error = new Error("This dashboard is available for admin accounts only.");
    error.statusCode = 403;
    throw error;
  }

  return session;
}
