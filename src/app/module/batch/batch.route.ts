import { Router } from "express";
import { auth } from "../../middleware/checkAuth";
import { validateRequest } from "../../middleware/validateReques";
import { Role } from "../../../generated/prisma/enums";
import { BatchController } from "./batch.controller";
import { BatchValidation } from "./batch.validation";

const router = Router();

router.post(
  "/create-batch",
  auth(Role.SUPER_ADMIN, Role.REGISTRAR, Role.DEPARTMENT_ADMIN),
  validateRequest(BatchValidation.CreateBatchZodSchema),
  BatchController.createBatch,
);

router.get(
  "/all-batches",
  validateRequest(BatchValidation.ListBatchesQueryZodSchema, "query"),
  BatchController.getAllBatches,
);

router.get(
  "/:batchId/students",
  validateRequest(BatchValidation.BatchIdParamsZodSchema, "params"),
  validateRequest(BatchValidation.BatchStudentsQueryZodSchema, "query"),
  BatchController.getBatchStudents,
);

router.patch(
  "/:batchId/promote",
  auth(Role.SUPER_ADMIN, Role.REGISTRAR),
  validateRequest(BatchValidation.BatchIdParamsZodSchema, "params"),
  BatchController.promoteBatch,
);

router.patch(
  "/:batchId/graduate",
  auth(Role.SUPER_ADMIN, Role.REGISTRAR),
  validateRequest(BatchValidation.BatchIdParamsZodSchema, "params"),
  BatchController.graduateBatch,
);

router.get(
  "/:batchId",
  validateRequest(BatchValidation.BatchIdParamsZodSchema, "params"),
  BatchController.getSingleBatch,
);

router.patch(
  "/:batchId",
  auth(Role.SUPER_ADMIN, Role.REGISTRAR, Role.DEPARTMENT_ADMIN),
  validateRequest(BatchValidation.BatchIdParamsZodSchema, "params"),
  validateRequest(BatchValidation.UpdateBatchZodSchema),
  BatchController.updateBatch,
);

router.delete(
  "/:batchId",
  auth(Role.SUPER_ADMIN),
  validateRequest(BatchValidation.BatchIdParamsZodSchema, "params"),
  BatchController.deleteBatch,
);

export const BatchRoutes = router;
