import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { auth } from "../../middleware/checkAuth";
import { AuthController } from "./auth.controller";
import { UserValidation } from "./auth.validation";
import { validateRequest } from "../../middleware/validateReques";
import { authRateLimiter } from "../../middleware/rateLimiter";

const router = Router();

router.post(
  "/register",
  authRateLimiter,
  validateRequest(UserValidation.StudentRegistrationZodSchema),
  AuthController.registerStudent,
);
router.post(
  "/verify-email",
  authRateLimiter,
  validateRequest(UserValidation.StudentEmailVerifyZodSchema),
  AuthController.verifyStudentEmail,
);
router.post(
  "/login",
  authRateLimiter,
  validateRequest(UserValidation.LoginZodSchema),
  AuthController.loginUser,
);
router.get(
  "/me",
  auth(
    Role.DEPARTMENT_ADMIN,
    Role.FINANCE_ADMIN,
    Role.INSTRUCTOR,
    Role.REGISTRAR,
    Role.STUDENT,
    Role.SUPER_ADMIN,
  ),
  AuthController.getMe,
);
router.post("/refresh-token", authRateLimiter, AuthController.refreshToken);
router.post(
  "/forgot-password",
  authRateLimiter,
  validateRequest(UserValidation.ForgotPasswordZodSchema),
  AuthController.forgotPassword,
);
router.post(
  "/reset-password",
  authRateLimiter,
  validateRequest(UserValidation.ResetPasswordZodSchema),
  AuthController.resetPassword,
);
router.post("/google", authRateLimiter, AuthController.googleLogin);
router.post(
  "/logout",
  AuthController.logOut,
);
export const AuthRoutes = router;
