import httpStatus from "http-status";
import { prisma } from "../../lib/prisma";
import { IQuery } from "../../interfaces";
import { AppError } from "../../utils/AppError";
import { buildPaginationMeta, getPagination } from "../../utils/pagination";
import type {
  BatchWhereInput,
  StudentProfileWhereInput,
} from "../../../generated/prisma/models";
import {
  BatchShift,
  BatchStatus,
  StudentStatus,
} from "../../../generated/prisma/enums";
import {
  ICreateBatchPayload,
  IUpdateBatchPayload,
} from "./batch.interface";

const toDate = (value?: string | Date | null) => {
  if (value === undefined || value === null || value === "") return null;
  return value instanceof Date ? value : new Date(value);
};

const isEnumValue = <T extends Record<string, string>>(
  enumObject: T,
  value: unknown,
): value is T[keyof T] =>
  typeof value === "string" && Object.values(enumObject).includes(value);

const parseBoolean = (value: unknown) => {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return undefined;
};

const getMaxSemesters = (durationYears?: number | null) =>
  (durationYears ?? 4) * 2;

const ensureProgramExists = async (programId: string) => {
  const program = await prisma.program.findFirst({
    where: { id: programId, isDeleted: false },
    select: {
      id: true,
      name: true,
      code: true,
      durationYears: true,
      departmentId: true,
    },
  });

  if (!program) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "Target program does not exist or has been soft-deleted.",
    );
  }

  return program;
};

const validateBatchDates = (dates: {
  startDate: Date;
  endDate?: Date | null;
  expectedGraduation?: Date | null;
}) => {
  if (Number.isNaN(dates.startDate.getTime())) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid batch start date.");
  }

  if (dates.endDate) {
    if (Number.isNaN(dates.endDate.getTime())) {
      throw new AppError(httpStatus.BAD_REQUEST, "Invalid batch end date.");
    }
    if (dates.endDate <= dates.startDate) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Batch end date must be later than its start date.",
      );
    }
  }

  if (dates.expectedGraduation) {
    if (Number.isNaN(dates.expectedGraduation.getTime())) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Invalid expected graduation date.",
      );
    }
    if (dates.expectedGraduation <= dates.startDate) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Expected graduation date must be later than the batch start date.",
      );
    }
  }
};

const createBatch = async (payload: ICreateBatchPayload) => {
  const program = await ensureProgramExists(payload.programId);

  const name = payload.name.trim();
  const code = payload.code.trim().toUpperCase();
  const startDate = new Date(payload.startDate);
  const endDate = toDate(payload.endDate);
  const expectedGraduation = toDate(payload.expectedGraduation);
  const status = payload.status ?? BatchStatus.UPCOMING;
  const isActive = payload.isActive ?? true;
  const capacity = payload.capacity ?? 60;
  const currentSemester = payload.currentSemester ?? 1;

  validateBatchDates({ startDate, endDate, expectedGraduation });

  if (status === BatchStatus.GRADUATED && !endDate) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "An end date is required when creating an already graduated batch.",
    );
  }

  if (status === BatchStatus.GRADUATED && isActive) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "A graduated batch cannot be active. Set isActive to false.",
    );
  }

  const maxSemesters = getMaxSemesters(program.durationYears);

  if (currentSemester > maxSemesters) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `Current semester cannot exceed ${maxSemesters} for this program.`,
    );
  }

  if (status === BatchStatus.ARCHIVED && isActive) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "An archived batch cannot be active. Set isActive to false.",
    );
  }

  const duplicateName = await prisma.batch.findFirst({
    where: {
      programId: program.id,
      name: { equals: name, mode: "insensitive" },
      isDeleted: false,
    },
    select: { id: true },
  });

  if (duplicateName) {
    throw new AppError(
      httpStatus.CONFLICT,
      `A batch named '${name}' already exists in this program.`,
    );
  }

  const duplicateCode = await prisma.batch.findFirst({
    where: {
      programId: program.id,
      code: { equals: code, mode: "insensitive" },
      isDeleted: false,
    },
    select: { id: true },
  });

  if (duplicateCode) {
    throw new AppError(
      httpStatus.CONFLICT,
      `A batch with code '${code}' already exists in this program.`,
    );
  }

  return prisma.batch.create({
    data: {
      name,
      code,
      programId: program.id,
      admissionYear: payload.admissionYear,
      session: payload.session?.trim() || null,
      shift: payload.shift ?? BatchShift.MORNING,
      startDate,
      endDate,
      expectedGraduation,
      capacity,
      currentSemester,
      status,
      isActive,
    },
    include: {
      program: {
        select: {
          id: true,
          name: true,
          code: true,
          degree: true,
          durationYears: true,
          totalCredits: true,
          department: { select: { id: true, name: true, code: true } },
        },
      },
      _count: {
        select: { students: true, studentApplications: true },
      },
    },
  });
};

const getAllBatches = async (query: IQuery) => {
  const { page, limit, skip, sortBy, sortOrder } = getPagination({
    query,
    allowedSortFields: [
      "name",
      "code",
      "admissionYear",
      "session",
      "startDate",
      "endDate",
      "capacity",
      "currentSemester",
      "status",
      "isActive",
      "createdAt",
      "updatedAt",
    ],
    defaultSortBy: "admissionYear",
    defaultSortOrder: "desc",
  });

  const andConditions: BatchWhereInput[] = [{ isDeleted: false }];

  if (query.searchTerm) {
    const searchTerm = String(query.searchTerm).trim();
    andConditions.push({
      OR: [
        { name: { contains: searchTerm, mode: "insensitive" } },
        { code: { contains: searchTerm, mode: "insensitive" } },
        { session: { contains: searchTerm, mode: "insensitive" } },
      ],
    });
  }

  if (query.programId) {
    andConditions.push({ programId: String(query.programId) });
  }

  if (query.departmentId) {
    andConditions.push({
      program: { departmentId: String(query.departmentId) },
    });
  }

  if (query.status !== undefined) {
    if (!isEnumValue(BatchStatus, query.status)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `Invalid batch status '${String(query.status)}'.`,
      );
    }
    andConditions.push({ status: query.status });
  }

  if (query.shift !== undefined) {
    if (!isEnumValue(BatchShift, query.shift)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `Invalid batch shift '${String(query.shift)}'.`,
      );
    }
    andConditions.push({ shift: query.shift });
  }

  if (query.admissionYear !== undefined) {
    const admissionYear = Number(query.admissionYear);
    if (!Number.isInteger(admissionYear)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Admission year filter must be an integer.",
      );
    }
    andConditions.push({ admissionYear });
  }

  if (query.currentSemester !== undefined) {
    const currentSemester = Number(query.currentSemester);
    if (!Number.isInteger(currentSemester)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Current semester filter must be an integer.",
      );
    }
    andConditions.push({ currentSemester });
  }

  const isActive = parseBoolean(query.isActive);
  if (isActive !== undefined) {
    andConditions.push({ isActive });
  }

  const where: BatchWhereInput = { AND: andConditions };

  const [data, total] = await Promise.all([
    prisma.batch.findMany({
      where,
      skip,
      take: limit,
      orderBy: { [sortBy]: sortOrder },
      include: {
        program: {
          select: {
            id: true,
            name: true,
            code: true,
            degree: true,
            durationYears: true,
            department: { select: { id: true, name: true, code: true } },
          },
        },
        _count: {
          select: { students: true, studentApplications: true },
        },
      },
    }),
    prisma.batch.count({ where }),
  ]);

  return {
    meta: buildPaginationMeta(page, limit, total),
    data,
  };
};

const getSingleBatch = async (id: string) => {
  const batch = await prisma.batch.findFirst({
    where: { id, isDeleted: false },
    include: {
      program: {
        select: {
          id: true,
          name: true,
          code: true,
          degree: true,
          durationYears: true,
          totalCredits: true,
          department: { select: { id: true, name: true, code: true } },
        },
      },
      _count: {
        select: { students: true, studentApplications: true },
      },
    },
  });

  if (!batch) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "The requested batch could not be found.",
    );
  }

  const statusCounts = await prisma.studentProfile.groupBy({
    by: ["status"],
    where: { batchId: id, isDeleted: false },
    _count: { _all: true },
  });

  const studentsByStatus: Record<StudentStatus, number> = {
    ACTIVE: 0,
    SUSPENDED: 0,
    GRADUATED: 0,
    WITHDRAWN: 0,
  };

  for (const row of statusCounts) {
    studentsByStatus[row.status] = row._count._all;
  }

  const totalStudents = Object.values(studentsByStatus).reduce(
    (sum, count) => sum + count,
    0,
  );
  const maxSemesters = getMaxSemesters(batch.program.durationYears);

  return {
    ...batch,
    statistics: {
      totalStudents,
      studentsByStatus,
      capacity: batch.capacity,
      availableSeats: Math.max(batch.capacity - totalStudents, 0),
      utilizationPercent: batch.capacity
        ? Math.round((totalStudents / batch.capacity) * 100)
        : 0,
      maxSemesters,
      isFinalSemester: batch.currentSemester >= maxSemesters,
    },
  };
};

const updateBatch = async (id: string, payload: IUpdateBatchPayload) => {
  const existing = await prisma.batch.findFirst({
    where: { id, isDeleted: false },
    include: { program: { select: { durationYears: true } } },
  });

  if (!existing) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "Target batch not found to modify.",
    );
  }

  const studentCount = await prisma.studentProfile.count({
    where: { batchId: id, isDeleted: false },
  });

  const isMovingProgram =
    payload.programId !== undefined && payload.programId !== existing.programId;

  if (isMovingProgram && studentCount > 0) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Cannot move a batch that still has students to another program. Transfer the students first.",
    );
  }

  let finalProgramDuration = existing.program.durationYears;

  if (isMovingProgram) {
    const newProgram = await ensureProgramExists(String(payload.programId));
    finalProgramDuration = newProgram.durationYears;
  }

  const finalProgramId = payload.programId ?? existing.programId;
  const finalName = payload.name?.trim() ?? existing.name;
  const finalCode = payload.code?.trim().toUpperCase() ?? existing.code;

  if (payload.name || isMovingProgram) {
    const duplicateName = await prisma.batch.findFirst({
      where: {
        id: { not: id },
        programId: finalProgramId,
        name: { equals: finalName, mode: "insensitive" },
        isDeleted: false,
      },
      select: { id: true },
    });

    if (duplicateName) {
      throw new AppError(
        httpStatus.CONFLICT,
        `Another batch named '${finalName}' already exists in this program.`,
      );
    }
  }

  if (payload.code || isMovingProgram) {
    const duplicateCode = await prisma.batch.findFirst({
      where: {
        id: { not: id },
        programId: finalProgramId,
        code: { equals: finalCode, mode: "insensitive" },
        isDeleted: false,
      },
      select: { id: true },
    });

    if (duplicateCode) {
      throw new AppError(
        httpStatus.CONFLICT,
        `Another batch with code '${finalCode}' already exists in this program.`,
      );
    }
  }

  const startDate = payload.startDate
    ? new Date(payload.startDate)
    : existing.startDate;
  const endDate =
    payload.endDate !== undefined ? toDate(payload.endDate) : existing.endDate;
  const expectedGraduation =
    payload.expectedGraduation !== undefined
      ? toDate(payload.expectedGraduation)
      : existing.expectedGraduation;

  validateBatchDates({ startDate, endDate, expectedGraduation });

  if (payload.capacity !== undefined && payload.capacity < studentCount) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `Capacity cannot be lower than the ${studentCount} students already assigned to this batch.`,
    );
  }

  const nextSemester = payload.currentSemester ?? existing.currentSemester;
  const maxSemesters = getMaxSemesters(finalProgramDuration);

  if (nextSemester > maxSemesters) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `Current semester cannot exceed ${maxSemesters} for this program.`,
    );
  }

  const nextStatus = payload.status ?? existing.status;

  if (
    nextStatus === BatchStatus.GRADUATED &&
    existing.status !== BatchStatus.GRADUATED
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Use the graduate action to graduate a batch so its students are updated as well.",
    );
  }

  if (
    existing.status === BatchStatus.GRADUATED &&
    nextStatus !== BatchStatus.GRADUATED
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "A graduated batch cannot be reopened.",
    );
  }

  let finalEndDate = endDate;
  const shouldSetEndDate =
    payload.endDate !== undefined ||
    (nextStatus === BatchStatus.GRADUATED && !existing.endDate);

  if (nextStatus === BatchStatus.GRADUATED && !finalEndDate) {
    finalEndDate = new Date();
  }

  let finalIsActive = payload.isActive ?? existing.isActive;

  if (
    nextStatus === BatchStatus.GRADUATED ||
    nextStatus === BatchStatus.ARCHIVED
  ) {
    finalIsActive = false;
  }

  return prisma.batch.update({
    where: { id },
    data: {
      name: payload.name ? finalName : undefined,
      code: payload.code ? finalCode : undefined,
      programId: isMovingProgram ? payload.programId : undefined,
      admissionYear: payload.admissionYear,
      session:
        payload.session !== undefined
          ? payload.session?.trim() || null
          : undefined,
      shift: payload.shift,
      startDate: payload.startDate ? startDate : undefined,
      endDate: shouldSetEndDate ? finalEndDate : undefined,
      expectedGraduation:
        payload.expectedGraduation !== undefined
          ? expectedGraduation
          : undefined,
      capacity: payload.capacity,
      currentSemester: payload.currentSemester,
      status: payload.status,
      isActive: finalIsActive,
    },
    include: {
      program: {
        select: {
          id: true,
          name: true,
          code: true,
          degree: true,
          durationYears: true,
          department: { select: { id: true, name: true, code: true } },
        },
      },
      _count: {
        select: { students: true, studentApplications: true },
      },
    },
  });
};

const deleteBatch = async (id: string) => {
  const batch = await prisma.batch.findFirst({
    where: { id, isDeleted: false },
    include: {
      _count: {
        select: { students: { where: { isDeleted: false } } },
      },
    },
  });

  if (!batch) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "Target batch does not exist or has already been soft-deleted.",
    );
  }

  if (batch._count.students > 0) {
    throw new AppError(
      httpStatus.CONFLICT,
      "Cannot delete a batch that still has students. Transfer the students to another batch first.",
    );
  }

  return prisma.batch.update({
    where: { id },
    data: {
      isDeleted: true,
      deletedAt: new Date(),
      isActive: false,
      status: BatchStatus.ARCHIVED,
    },
  });
};

const getBatchStudents = async (batchId: string, query: IQuery) => {
  const batch = await prisma.batch.findFirst({
    where: { id: batchId, isDeleted: false },
    select: { id: true, name: true, code: true, capacity: true },
  });

  if (!batch) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "The requested batch could not be found.",
    );
  }

  const { page, limit, skip, sortBy, sortOrder } = getPagination({
    query,
    allowedSortFields: [
      "studentIdNo",
      "semester",
      "status",
      "enrollmentDate",
      "createdAt",
      "updatedAt",
    ],
    defaultSortBy: "studentIdNo",
    defaultSortOrder: "asc",
  });

  const andConditions: StudentProfileWhereInput[] = [
    { batchId, isDeleted: false },
  ];

  if (query.searchTerm) {
    const searchTerm = String(query.searchTerm).trim();
    andConditions.push({
      OR: [
        { studentIdNo: { contains: searchTerm, mode: "insensitive" } },
        {
          user: {
            firstName: { contains: searchTerm, mode: "insensitive" },
          },
        },
        {
          user: {
            lastName: { contains: searchTerm, mode: "insensitive" },
          },
        },
        {
          user: {
            email: { contains: searchTerm, mode: "insensitive" },
          },
        },
      ],
    });
  }

  if (query.status !== undefined) {
    if (!isEnumValue(StudentStatus, query.status)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `Invalid student status '${String(query.status)}'.`,
      );
    }
    andConditions.push({ status: query.status });
  }

  if (query.semester !== undefined) {
    const semester = Number(query.semester);
    if (!Number.isInteger(semester)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Semester filter must be an integer.",
      );
    }
    andConditions.push({ semester });
  }

  const where: StudentProfileWhereInput = { AND: andConditions };

  const [data, total] = await Promise.all([
    prisma.studentProfile.findMany({
      where,
      skip,
      take: limit,
      orderBy: { [sortBy]: sortOrder },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            middleName: true,
            lastName: true,
            email: true,
            phone: true,
            status: true,
          },
        },
        program: { select: { id: true, name: true, code: true } },
      },
    }),
    prisma.studentProfile.count({ where }),
  ]);

  return {
    meta: buildPaginationMeta(page, limit, total),
    batch,
    data,
  };
};

const promoteBatch = async (id: string) => {
  const batch = await prisma.batch.findFirst({
    where: { id, isDeleted: false },
    include: {
      program: { select: { id: true, name: true, code: true, durationYears: true } },
    },
  });

  if (!batch) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "The requested batch could not be found.",
    );
  }

  if (batch.status !== BatchStatus.RUNNING) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Only a running batch can be promoted to the next semester.",
    );
  }

  const maxSemesters = getMaxSemesters(batch.program.durationYears);

  if (batch.currentSemester >= maxSemesters) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `This batch is already in its final semester (${maxSemesters}). Use the graduate action instead.`,
    );
  }

  const nextSemester = batch.currentSemester + 1;

  return prisma.$transaction(async (tx) => {
    const activeStudents = await tx.studentProfile.count({
      where: {
        batchId: id,
        status: StudentStatus.ACTIVE,
        isDeleted: false,
      },
    });

    if (activeStudents === 0) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "This batch has no active students to promote.",
      );
    }

    await tx.studentProfile.updateMany({
      where: {
        batchId: id,
        status: StudentStatus.ACTIVE,
        isDeleted: false,
      },
      data: { semester: nextSemester },
    });

    const updatedBatch = await tx.batch.update({
      where: { id },
      data: { currentSemester: nextSemester },
      include: {
        program: {
          select: { id: true, name: true, code: true, durationYears: true },
        },
        _count: { select: { students: true } },
      },
    });

    return {
      batch: updatedBatch,
      promotedStudents: activeStudents,
      previousSemester: batch.currentSemester,
      currentSemester: nextSemester,
    };
  });
};

const graduateBatch = async (id: string) => {
  const batch = await prisma.batch.findFirst({
    where: { id, isDeleted: false },
    select: { id: true, status: true, endDate: true, name: true, code: true },
  });

  if (!batch) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "The requested batch could not be found.",
    );
  }

  if (batch.status !== BatchStatus.RUNNING) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Only a running batch can be graduated.",
    );
  }

  return prisma.$transaction(async (tx) => {
    const graduatedStudents = await tx.studentProfile.updateMany({
      where: {
        batchId: id,
        status: StudentStatus.ACTIVE,
        isDeleted: false,
      },
      data: { status: StudentStatus.GRADUATED },
    });

    const updatedBatch = await tx.batch.update({
      where: { id },
      data: {
        status: BatchStatus.GRADUATED,
        isActive: false,
        endDate: batch.endDate ?? new Date(),
      },
      include: {
        program: {
          select: { id: true, name: true, code: true, durationYears: true },
        },
        _count: { select: { students: true } },
      },
    });

    return {
      batch: updatedBatch,
      graduatedStudents: graduatedStudents.count,
    };
  });
};

export const BatchService = {
  createBatch,
  getAllBatches,
  getSingleBatch,
  getBatchStudents,
  updateBatch,
  deleteBatch,
  promoteBatch,
  graduateBatch,
};
