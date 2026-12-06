import crypto from "node:crypto";
import config from "../config";
import { redisClient } from "../lib/redis";
import { parseDurationSeconds } from "./duration";

const refreshTokenKey = (userId: string, jti: string) =>
  `refresh-token:${userId}:${jti}`;

const accessTokenKey = (userId: string, jti: string) =>
  `access-token:${userId}:${jti}`;

export const refreshTokenTtlSeconds = parseDurationSeconds(
  config.jwt_refresh_expires_in,
  7 * 24 * 60 * 60,
);

export const accessTokenTtlSeconds = parseDurationSeconds(
  config.jwt_access_expires_in,
  24 * 60 * 60,
);

export const createTokenJti = () => crypto.randomUUID();

/**
 * Refresh tokens are stored as a Redis allowlist. A token whose `jti` is not
 * present is treated as revoked, which makes logout and rotation effective even
 * though the JWT signature itself is still valid.
 */
export const storeRefreshToken = async (userId: string, jti: string) => {
  await redisClient.set(refreshTokenKey(userId, jti), "1", {
    expiration: { type: "EX", value: refreshTokenTtlSeconds },
  });
};

export const isRefreshTokenActive = async (userId: string, jti?: string) => {
  if (!jti) return false;
  return (await redisClient.exists(refreshTokenKey(userId, jti))) === 1;
};

export const revokeRefreshToken = async (userId: string, jti?: string) => {
  if (!jti) return;
  await redisClient.del(refreshTokenKey(userId, jti));
};

/**
 * Access tokens are also allowlisted so that logout revokes them immediately
 * instead of waiting for the 24h expiry window.
 */
export const storeAccessToken = async (userId: string, jti: string) => {
  await redisClient.set(accessTokenKey(userId, jti), "1", {
    expiration: { type: "EX", value: accessTokenTtlSeconds },
  });
};

export const isAccessTokenActive = async (userId: string, jti?: string) => {
  if (!jti) return false;
  return (await redisClient.exists(accessTokenKey(userId, jti))) === 1;
};

export const revokeAccessToken = async (userId: string, jti?: string) => {
  if (!jti) return;
  await redisClient.del(accessTokenKey(userId, jti));
};

export const revokeAllSessions = async (userId: string) => {
  const keys = [
    ...(await redisClient.keys(`access-token:${userId}:*`)),
    ...(await redisClient.keys(`refresh-token:${userId}:*`)),
  ];

  if (keys.length > 0) {
    await redisClient.del(keys);
  }
};
