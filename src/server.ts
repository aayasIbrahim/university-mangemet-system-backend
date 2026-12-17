import type { IncomingMessage, ServerResponse } from "node:http";
import app from "./app";
import config from "./app/config";
import { transporter } from "./app/lib/nodemailer";

import { prisma } from "./app/lib/prisma";
import { redisClient } from "./app/lib/redis";
import {
  seedIndustryData,
  seedSuperAdmin,
  seedTesterAdmin,
  seedTesterAcademicUsers,
} from "./app/utils/seed";

const PORT = config.port;
const isVercel = Boolean(process.env.VERCEL);

let initPromise: Promise<void> | null = null;

const initialize = async () => {
  await prisma.$connect();
  console.log("Connected to the database successfully.");

  if (!redisClient.isOpen) {
    await redisClient.connect();
  }
  console.log("Connected to Redis successfully.");

  try {
    await transporter.verify();
    console.log("Nodemailer Connected Successfully.");
  } catch (error) {
    console.error("Nodemailer verification failed:", error);
    if (!isVercel) throw error;
  }

  // Seeding on every serverless cold start is slow and unnecessary.
  if (!isVercel) {
    await seedSuperAdmin();
    await seedTesterAdmin();
    await seedTesterAcademicUsers();
    await seedIndustryData();
  }
};

const ensureInitialized = () => {
  if (!initPromise) {
    initPromise = initialize().catch((error) => {
      // Allow the next request to retry initialization after a failure.
      initPromise = null;
      throw error;
    });
  }
  return initPromise;
};

// Vercel serverless handler: initialize once per cold start, then delegate to Express.
const handler = async (req: IncomingMessage, res: ServerResponse) => {
  await ensureInitialized();
  app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
};

if (!isVercel) {
  ensureInitialized()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`Server is running on port ${PORT}`);
      });
    })
    .catch(async (error) => {
      console.error("Error starting the server:", error);
      await prisma.$disconnect();
      if (redisClient.isOpen) {
        await redisClient.disconnect();
      }
      process.exit(1);
    });
}

export default handler;
export { app };
