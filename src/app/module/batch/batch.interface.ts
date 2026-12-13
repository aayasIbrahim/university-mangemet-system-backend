import type { BatchShift, BatchStatus } from "../../../generated/prisma/enums";

export interface ICreateBatchPayload {
  name: string;
  code: string;
  programId: string;
  admissionYear: number;
  session?: string | null;
  shift?: BatchShift;
  startDate: string | Date;
  endDate?: string | Date | null;
  expectedGraduation?: string | Date | null;
  capacity?: number;
  currentSemester?: number;
  status?: BatchStatus;
  isActive?: boolean;
}

export type IUpdateBatchPayload = Partial<ICreateBatchPayload>;
