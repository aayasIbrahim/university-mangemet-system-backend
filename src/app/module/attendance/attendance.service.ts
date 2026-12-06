import httpStatus from "http-status";
import {
  AttendanceStatus,
  EnrollmentStatus,
  Role,
} from "../../../generated/prisma/enums";
import { AttendanceWhereInput } from "../../../generated/prisma/models";
import { prisma } from "../../lib/prisma";
import { RequestUser } from "../../middleware/checkAuth";
import { IQuery } from "../../interfaces";
import { AppError } from "../../utils/AppError";
import {
  buildPaginationMeta,
  getPagination,
} from "../../utils/pagination";
import {
  IMarkAttendancePayload,
  IUpdateAttendancePayload,
} from "./attendance.interface";

const resolveInstructorProfile = async (userId: string) => {
  const instructor = await prisma.instructorProfile.findFirst({
    where: { userId, status: "ACTIVE" },
    select: { id: true },
  });

  if (!instructor) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "Instructor profile not found for the current user.",
    );
  }

  return instructor;
};

const resolveStudentProfile = async (userId: string) => {
  const student = await prisma.studentProfile.findFirst({
    where: { userId, isDeleted: false },
    select: { id: true },
  });

  if (!student) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "Student profile not found for the current user.",
    );
  }

  return student;
};

const sessionInclude = {
  section: { select: { id: true, instructorId: true } },
} as const;

const assertCanManageSession = async (
  requestUser: RequestUser,
  section: { id: string; instructorId: string | null },
) => {
  if (requestUser.role !== Role.INSTRUCTOR) return;

  const instructor = await resolveInstructorProfile(requestUser.userId);

  if (section.instructorId !== instructor.id) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You can only manage attendance for sections assigned to you.",
    );
  }
};

const markSessionAttendance = async (
  classSessionId: string,
  requestUser: RequestUser,
  payload: IMarkAttendancePayload,
) => {
  const session = await prisma.classSession.findUnique({
    where: { id: classSessionId },
    select: { id: true, status: true, sectionId: true, ...sessionInclude },
  });

  if (!session) {
    throw new AppError(httpStatus.NOT_FOUND, "Class session not found.");
  }

  if (session.status === "CANCELLED") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Attendance cannot be marked for a cancelled class session.",
    );
  }

  await assertCanManageSession(requestUser, session.section);

  const studentIds = payload.attendances.map((record) => record.studentId);

  const enrolledStudents = await prisma.courseEnrollment.findMany({
    where: {
      sectionId: session.sectionId,
      studentId: { in: studentIds },
      status: EnrollmentStatus.ENROLLED,
    },
    select: { studentId: true },
  });

  const enrolledStudentIds = new Set(
    enrolledStudents.map((enrollment) => enrollment.studentId),
  );
  const invalidIds = studentIds.filter(
    (studentId) => !enrolledStudentIds.has(studentId),
  );

  if (invalidIds.length > 0) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `These students are not enrolled in this section: ${invalidIds.join(", ")}`,
    );
  }

  await prisma.$transaction(
    payload.attendances.map(({ studentId, status, remarks }) =>
      prisma.attendance.upsert({
        where: {
          classSessionId_studentId: {
            classSessionId,
            studentId,
          },
        },
        update: {
          status,
          remarks: remarks?.trim() || null,
          submittedById: requestUser.userId,
        },
        create: {
          classSessionId,
          studentId,
          status,
          remarks: remarks?.trim() || null,
          submittedById: requestUser.userId,
        },
      }),
    ),
  );

  return prisma.attendance.findMany({
    where: { classSessionId },
    orderBy: { createdAt: "asc" },
    include: {
      student: {
        select: {
          id: true,
          user: {
            select: {
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      },
      submittedBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
    },
  });
};

const getSessionAttendance = async (
  classSessionId: string,
  requestUser: RequestUser,
  query: IQuery,
) => {
  const session = await prisma.classSession.findUnique({
    where: { id: classSessionId },
    select: { id: true, sectionId: true, ...sessionInclude },
  });

  if (!session) {
    throw new AppError(httpStatus.NOT_FOUND, "Class session not found.");
  }

  if (requestUser.role === Role.STUDENT) {
    const student = await resolveStudentProfile(requestUser.userId);
    const enrollment = await prisma.courseEnrollment.findFirst({
      where: {
        sectionId: session.sectionId,
        studentId: student.id,
        status: EnrollmentStatus.ENROLLED,
      },
      select: { id: true },
    });

    if (!enrollment) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        "You are not enrolled in the section for this class session.",
      );
    }
  } else {
    await assertCanManageSession(requestUser, session.section);
  }

  const { page, limit, skip, sortBy, sortOrder } = getPagination({
    query,
    allowedSortFields: ["createdAt", "updatedAt", "status"],
    defaultSortBy: "createdAt",
  });

  const andConditions: AttendanceWhereInput[] = [{ classSessionId }];

  if (query.status) {
    andConditions.push({ status: query.status as AttendanceStatus });
  }

  const where: AttendanceWhereInput = { AND: andConditions };

  const [data, total] = await Promise.all([
    prisma.attendance.findMany({
      where,
      skip,
      take: limit,
      orderBy: { [sortBy]: sortOrder },
      include: {
        student: {
          select: {
            id: true,
            user: {
              select: {
                firstName: true,
                lastName: true,
                email: true,
              },
            },
          },
        },
        submittedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    }),
    prisma.attendance.count({ where }),
  ]);

  return {
    data,
    meta: buildPaginationMeta(page, limit, total),
  };
};

const getStudentAttendance = async (
  studentId: string,
  requestUser: RequestUser,
  query: IQuery,
) => {
  if (requestUser.role === Role.STUDENT) {
    const student = await resolveStudentProfile(requestUser.userId);

    if (student.id !== studentId) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        "You can only view your own attendance history.",
      );
    }
  }

  const { page, limit, skip, sortBy, sortOrder } = getPagination({
    query,
    allowedSortFields: ["createdAt", "updatedAt", "status"],
    defaultSortBy: "createdAt",
  });

  const andConditions: AttendanceWhereInput[] = [{ studentId }];

  if (requestUser.role === Role.INSTRUCTOR) {
    const instructor = await resolveInstructorProfile(requestUser.userId);
    andConditions.push({
      classSession: { section: { instructorId: instructor.id } },
    });
  }

  if (query.status) {
    andConditions.push({ status: query.status as AttendanceStatus });
  }

  const where: AttendanceWhereInput = { AND: andConditions };

  const [data, total] = await Promise.all([
    prisma.attendance.findMany({
      where,
      skip,
      take: limit,
      orderBy: { [sortBy]: sortOrder },
      include: {
        classSession: {
          select: {
            id: true,
            date: true,
            startTime: true,
            endTime: true,
            topic: true,
            status: true,
          },
        },
        submittedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    }),
    prisma.attendance.count({ where }),
  ]);

  return {
    data,
    meta: buildPaginationMeta(page, limit, total),
  };
};

const updateAttendance = async (
  attendanceId: string,
  requestUser: RequestUser,
  payload: IUpdateAttendancePayload,
) => {
  const existingAttendance = await prisma.attendance.findUnique({
    where: { id: attendanceId },
    select: {
      id: true,
      classSession: {
        select: { section: { select: { id: true, instructorId: true } } },
      },
    },
  });

  if (!existingAttendance) {
    throw new AppError(httpStatus.NOT_FOUND, "Attendance record not found.");
  }

  await assertCanManageSession(
    requestUser,
    existingAttendance.classSession.section,
  );

  return prisma.attendance.update({
    where: { id: attendanceId },
    data: {
      status: payload.status,
      remarks:
        payload.remarks !== undefined
          ? payload.remarks?.trim() || null
          : undefined,
      submittedById: requestUser.userId,
    },
    include: {
      student: {
        select: {
          id: true,
          user: {
            select: {
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      },
      submittedBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
    },
  });
};

export const AttendanceService = {
  markSessionAttendance,
  getSessionAttendance,
  getStudentAttendance,
  updateAttendance,
};
