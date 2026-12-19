import httpStatus from "http-status";
import { prisma } from "../../lib/prisma";
import { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";

import { EnrollmentStatus, Role } from "../../../generated/prisma/enums";
import { IEnrollCoursePayload } from "./courseEnrollment.interface";
import { IQuery } from "../../interfaces";
import { CourseEnrollmentWhereInput } from "../../../generated/prisma/models";
import { calculateGradeAndPoint } from "./courseEnrollment.utils";
import {
  buildPaginationMeta,
  getPagination,
} from "../../utils/pagination";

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

const enrollInCourse = async (payload: IEnrollCoursePayload) => {
  const { studentId, sectionId } = payload;
  try {
    return await prisma.$transaction(
      async (tx) => {
        const [student, targetSection] = await Promise.all([
          tx.studentProfile.findFirst({
            where: { id: studentId, isDeleted: false, status: "ACTIVE" },
            select: { id: true },
          }),
          tx.section.findFirst({
            where: { id: sectionId, isDeleted: false, isActive: true },
            select: {
              courseId: true,
              semesterId: true,
              capacity: true,
              sectionName: true,
            },
          }),
        ]);

        if (!student) {
          throw new AppError(
            httpStatus.NOT_FOUND,
            "Active student profile not found.",
          );
        }

        if (!targetSection) {
          throw new AppError(
            httpStatus.NOT_FOUND,
            "Target course section does not exist.",
          );
        }

        const { courseId, semesterId, capacity, sectionName } = targetSection;
        const existingEnrollment = await tx.courseEnrollment.findFirst({
          where: {
            studentId,
            semesterId,
            courseId,
            status: EnrollmentStatus.ENROLLED,
          },
          select: { id: true },
        });

        if (existingEnrollment) {
          throw new AppError(
            httpStatus.CONFLICT,
            `Student is already registered in this course for the current semester under section ${sectionName}.`,
          );
        }

        const currentEnrolledCount = await tx.courseEnrollment.count({
          where: { sectionId, status: EnrollmentStatus.ENROLLED },
        });

        if (currentEnrolledCount >= capacity) {
          throw new AppError(
            httpStatus.BAD_REQUEST,
            `Section '${sectionName}' has reached its maximum capacity of ${capacity} students.`,
          )
        }

        return tx.courseEnrollment.create({
          data: { studentId, sectionId, semesterId, courseId },
          include: { course: true, section: true, student: true },
        });
      },
      { isolationLevel: "Serializable" },
    );
  } catch (error) {
    if (error instanceof AppError) throw error;

    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "P2002"
    ) {
      throw new AppError(
        httpStatus.CONFLICT,
        "Student is already enrolled in this course section.",
      );
    }

    throw error;
  }
};


const updateEnrollmentMarks = async (
  enrollmentId: string,
  payload: any,
  requestUser: RequestUser,
) => {
  const currentEnrollment = await prisma.courseEnrollment.findUnique({
    where: { id: enrollmentId },
    include: { section: { select: { instructorId: true } } },
  });

  if (!currentEnrollment) {
    throw new AppError(httpStatus.NOT_FOUND, "Enrollment record not found.");
  }

  if (requestUser.role === Role.INSTRUCTOR) {
    const instructor = await resolveInstructorProfile(requestUser.userId);

    if (currentEnrollment.section.instructorId !== instructor.id) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        "You can only update marks for sections assigned to you.",
      );
    }
  }

  const classTestsMark = payload.classTestsMark ?? currentEnrollment.classTestsMark;
  const midTermMark = payload.midTermMark ?? currentEnrollment.midTermMark;
  const finalExamMark = payload.finalExamMark ?? currentEnrollment.finalExamMark;
  const attendanceMark = payload.attendanceMark ?? currentEnrollment.attendanceMark;

  const totalMark = classTestsMark + midTermMark + finalExamMark + attendanceMark;

  const { finalGradePoint, finalLetterGrade } = calculateGradeAndPoint(totalMark);

  return await prisma.courseEnrollment.update({
    where: { id: enrollmentId },
    data: {
      classTestsMark,
      midTermMark,
      finalExamMark,
      attendanceMark,
      totalMark,
      finalGradePoint,
      finalLetterGrade
    }
  });
};

const dropEnrolledCourse = async (
  enrollmentId: string,
  requestUser: RequestUser,
) => {
  const isEnrollmentExist = await prisma.courseEnrollment.findUnique({
    where: { id: enrollmentId },
    include: { student: { select: { userId: true } } },
  });

  if (
    !isEnrollmentExist ||
    isEnrollmentExist.status === EnrollmentStatus.DROPPED
  ) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "Active course enrollment record not found.",
    );
  }

  if (
    requestUser.role === Role.STUDENT &&
    isEnrollmentExist.student.userId !== requestUser.userId
  ) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You can only drop your own enrollment.",
    );
  }

  if (isEnrollmentExist.finalGradePoint !== null) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Forbidden: Cannot drop a course after evaluation and grade allocation.",
    );
  }

  return await prisma.courseEnrollment.update({
    where: { id: enrollmentId },
    data: {
      status: EnrollmentStatus.DROPPED,
    },
  });
};

const getEnrollments = async (
  filters: { studentId?: string; instructorId?: string },
  query: IQuery,
) => {
  const { page, limit, skip, sortBy, sortOrder } = getPagination({
    query,
    allowedSortFields: [
      "enrolledAt",
      "updatedAt",
      "totalMark",
      "finalGradePoint",
      "status",
    ],
    defaultSortBy: "enrolledAt",
  });

  const andConditions: CourseEnrollmentWhereInput[] = [];

  if (filters.studentId) andConditions.push({ studentId: filters.studentId });
  if (filters.instructorId)
    andConditions.push({ section: { instructorId: filters.instructorId } });
  if (query.semesterId) andConditions.push({ semesterId: query.semesterId });
  if (query.status)
    andConditions.push({ status: query.status as EnrollmentStatus });

  const whereConditions: CourseEnrollmentWhereInput = {
    AND: andConditions,
  };

  const [enrollments, total] = await Promise.all([
    prisma.courseEnrollment.findMany({
      where: whereConditions,
      skip,
      take: limit,
      orderBy: { [sortBy]: sortOrder },
      include: {
        course: { select: { title: true, code: true, credits: true } },
        section: { select: { sectionName: true, roomNumber: true } },
        semester: { select: { name: true, code: true, isCurrent: true } },
        student: {
          select: {
            id: true,
            studentIdNo: true,
            user: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
              },
            },
          },
        },
      },
    }),
    prisma.courseEnrollment.count({ where: whereConditions }),
  ]);

  return {
    meta: buildPaginationMeta(page, limit, total),
    data: enrollments,
  };
};

export const CourseEnrollmentService = {
  enrollInCourse,
  updateEnrollmentMarks,
  dropEnrolledCourse,
  getEnrollments,
};
