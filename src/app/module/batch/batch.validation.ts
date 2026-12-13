import { z } from "zod";
import { BatchShift, BatchStatus } from "../../../generated/prisma/enums";

const currentYear = new Date().getFullYear();

const BatchFieldsSchema = z.object({
  name: z
    .string({ message: "Batch name is required" })
    .trim()
    .min(2, "Batch name must be at least 2 characters long")
    .max(50, "Batch name cannot exceed 50 characters"),

  code: z
    .string({ message: "Batch code is required" })
    .trim()
    .min(2, "Batch code must be at least 2 characters long")
    .max(30, "Batch code cannot exceed 30 characters"),

  programId: z
    .string({ message: "Program ID is required" })
    .uuid("Invalid Program ID format"),

  admissionYear: z
    .number({ message: "Admission year is required" })
    .int("Admission year must be an integer")
    .min(1900, "Admission year is invalid")
    .max(currentYear + 5, "Admission year cannot be more than 5 years ahead"),

  session: z
    .string()
    .trim()
    .max(30, "Session cannot exceed 30 characters")
    .nullish(),

  shift: z.nativeEnum(BatchShift).optional(),

  startDate: z
    .string({ message: "Start date is required" })
    .datetime({ message: "Invalid start date format. Must be an ISO string" }),

  endDate: z
    .string()
    .datetime({ message: "Invalid end date format. Must be an ISO string" })
    .nullish(),

  expectedGraduation: z
    .string()
    .datetime({
      message: "Invalid expected graduation format. Must be an ISO string",
    })
    .nullish(),

  capacity: z
    .number({ message: "Capacity must be a number" })
    .int("Capacity must be an integer")
    .positive("Capacity must be a positive number")
    .max(2000, "Capacity cannot exceed 2000 students")
    .optional(),

  currentSemester: z
    .number({ message: "Current semester must be a number" })
    .int("Current semester must be an integer")
    .min(1, "Current semester must be at least 1")
    .max(20, "Current semester cannot exceed 20")
    .optional(),

  status: z.nativeEnum(BatchStatus).optional(),

  isActive: z.boolean().optional(),
});

const validateDateOrder = (
  data: { startDate?: string; endDate?: string | null; expectedGraduation?: string | null },
  ctx: z.RefinementCtx,
) => {
  if (!data.startDate) return;

  const start = new Date(data.startDate);

  if (data.endDate && new Date(data.endDate) <= start) {
    ctx.addIssue({
      code: "custom",
      message: "Batch end date must be later than its start date",
      path: ["endDate"],
    });
  }

  if (data.expectedGraduation && new Date(data.expectedGraduation) <= start) {
    ctx.addIssue({
      code: "custom",
      message: "Expected graduation must be later than the batch start date",
      path: ["expectedGraduation"],
    });
  }
};

const CreateBatchZodSchema = BatchFieldsSchema.superRefine(validateDateOrder);

const UpdateBatchZodSchema = BatchFieldsSchema.partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one batch field is required for update.",
  })
  .superRefine(validateDateOrder);

export const BatchValidation = {
  CreateBatchZodSchema,
  UpdateBatchZodSchema,
};
