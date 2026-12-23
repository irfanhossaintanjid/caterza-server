import { MongoClient } from "mongodb";
import { env } from "./env.js";

let client;
let database;
let connectionPromise;

export async function connectDB() {
  if (database) {
    return database;
  }

  if (!connectionPromise) {
    client = new MongoClient(env.mongodbUri);
    connectionPromise = client
      .connect()
      .then((connectedClient) => {
        database = connectedClient.db(env.dbName);
        console.log(`Connected to MongoDB database "${env.dbName}".`);
        return database;
      })
      .catch((error) => {
        client = undefined;
        database = undefined;
        connectionPromise = undefined;
        throw error;
      });
  }

  return connectionPromise;
}

export function getDB() {
  if (!database) {
    throw new Error("MongoDB is not connected. Call connectDB() first.");
  }

  return database;
}

export async function closeDB() {
  if (!client) {
    return;
  }

  await client.close();
  client = undefined;
  database = undefined;
  connectionPromise = undefined;
}
