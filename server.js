import { env } from "./src/config/env.js";
import { closeDB, connectDB } from "./src/config/db.js";
import { initializeAuth } from "./src/config/auth.js";
import { initializeIndexes } from "./src/config/indexes.js";
import app from "./src/app.js";

let httpServer;
let isShuttingDown = false;

async function startServer() {
  await connectDB();
  initializeAuth();
  await initializeIndexes();

  httpServer = app.listen(env.port);

  await new Promise((resolve, reject) => {
    httpServer.once("listening", resolve);
    httpServer.once("error", reject);
  });

  console.log(`Caterza API is listening on port ${env.port}.`);
}

async function shutdown(signal) {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;
  console.log(`${signal} received. Shutting down Caterza API.`);

  try {
    if (httpServer) {
      await new Promise((resolve, reject) => {
        httpServer.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
    }

    await closeDB();
  } catch (error) {
    console.error("Failed to shut down cleanly:", error);
    process.exitCode = 1;
    return;
  }

  process.exitCode = 0;
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await startServer();
} catch (error) {
  console.error("Failed to start Caterza API:", error);

  try {
    await closeDB();
  } catch (shutdownError) {
    console.error("Failed to close MongoDB after startup error:", shutdownError);
  }

  process.exitCode = 1;
}
