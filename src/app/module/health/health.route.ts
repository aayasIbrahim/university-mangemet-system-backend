import { Router } from "express";
import httpStatus from "http-status";
import { prisma } from "../../lib/prisma";
import { redisClient } from "../../lib/redis";

const router = Router();

const checkDatabase = async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
};

const checkRedis = async () => {
  try {
    return redisClient.isReady && (await redisClient.ping()) === "PONG";
  } catch {
    return false;
  }
};

router.get("/", async (_req, res) => {
  const [database, redis] = await Promise.all([checkDatabase(), checkRedis()]);
  const healthy = database && redis;

  res.status(healthy ? httpStatus.OK : httpStatus.SERVICE_UNAVAILABLE).json({
    success: healthy,
    statusCode: healthy
      ? httpStatus.OK
      : httpStatus.SERVICE_UNAVAILABLE,
    message: healthy
      ? "Service is healthy"
      : "Service is degraded",
    checks: {
      database: database ? "up" : "down",
      redis: redis ? "up" : "down",
    },
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

export const HealthRoutes = router;
