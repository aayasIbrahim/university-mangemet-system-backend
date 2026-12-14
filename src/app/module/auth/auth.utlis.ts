import { SignOptions } from "jsonwebtoken";
import { Role } from "../../../generated/prisma/enums";
import { jwtUtils } from "../../utils/jwt";
import config from "../../config";

type TokenUser = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: Role;
};

export const issueTokenPair = async (user: TokenUser) => {
  const basePayload = {
    userId: user.id,
    fristName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    role: user.role,
  };

  const accessToken = jwtUtils.createToken(
    basePayload,
    config.jwt_access_secret,
    config.jwt_access_expires_in as SignOptions,
  );

  const refreshToken = jwtUtils.createToken(
    basePayload,
    config.jwt_refresh_secret,
    config.jwt_refresh_expires_in as SignOptions,
  );

  return { accessToken, refreshToken };
};
export const authCookieOptions = {
  httpOnly: true,
  secure: config.node_env !== "development",
  sameSite: config.node_env === "development" ? ("lax" as const) : ("none" as const),
  path: "/",
};