import httpStatus from "http-status";
import {
  ExamStatus,
  ExamType,
  EnrollmentStatus,
  Role,
} from "../../../generated/prisma/enums";
import { ExamWhereInput } from "../../../generated/prisma/models";
import { prisma } from "../../lib/prisma";
import { RequestUser } from "../../middleware/checkAuth";
import { IQuery } from "../../interfaces";
import { AppError } from "../../utils/AppError";
import {
  buildPaginationMeta,
  getPagination,
} from "../../utils/pagination";
import {
  ICreateExamPayload,
  IExamMarkPayload,
  ISubmitExamMarksPayload,
  IUpdateExamPayload,
} from "./exam.interface";

const resolveStudentProfile = async (userId: string) => {
  const student = await prisma.studentProfile.findFirst({
    where: { userId, isDeleted: false },
    select: { id: true },
  });

  if (!student) {
    throw new AppError(httpStatus.NOT_FOUND, "Student profile not found.");
  }

  return student;
};

const assertStudentEnrolledInExamSection = async (
  studentId: string,
  sectionId: string,
) => {
  const enrollment = await prisma.courseEnrollment.findFirst({
    where: {
      sectionId,
      studentId,
      status: { in: [EnrollmentStatus.ENROLLED, EnrollmentStatus.COMPLETED] },
    },
    select: { id: true },
  });

  if (!enrollment) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You are not enrolled in the section for this exam.",
    );
  }
};

const createExam = async (payload: ICreateExamPayload) => {
  const section = await prisma.section.findUnique({
    where: { id: payload.sectionId },
    select: { id: true, courseId: true, semesterId: true },
  });

  if (!section) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "Section not found for this exam.",
    );
  }

  const instructor = await prisma.instructorProfile.findUnique({
    where: { id: payload.instructorId },
    select: { id: true, departmentId: true },
  });

  if (!instructor) {
    throw new AppError(httpStatus.NOT_FOUND, "Instructor not found.");
  }

  const examDate = new Date(payload.examDate);
  if (Number.isNaN(examDate.getTime())) {
    throw new AppError(httpStatus.BAD_REQUEST, "Exam date is invalid.");
  }

  return prisma.exam.create({
    data: {
      title: payload.title.trim(),
      type: payload.type,
      status: payload.status ?? ExamStatus.SCHEDULED,
      totalMarks: Number(payload.totalMarks),
      weightage: Number(payload.weightage),
      examDate,
      startTime: payload.startTime,
      endTime: payload.endTime,
      roomNumber: payload.roomNumber?.trim() || null,
      sectionId: payload.sectionId,
      instructorId: payload.instructorId,
    },
    include: {
      section: {
        select: {
          id: true,
          sectionName: true,
          course: { select: { id: true, code: true, title: true } },
        },
      },
      instructor: {
        include: {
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
  });
};

const getAllExams = async (query: IQuery, requestUser: RequestUser) => {
  const { page, limit, skip, sortBy, sortOrder } = getPagination({
    query,
    allowedSortFields: [
      "createdAt",
      "updatedAt",
      "examDate",
      "startTime",
      "endTime",
      "totalMarks",
      "weightage",
      "status",
    ],
    defaultSortBy: "examDate",
  });

  const andConditions: ExamWhereInput[] = [];

  if (requestUser.role === Role.STUDENT) {
    const student = await resolveStudentProfile(requestUser.userId);
    const enrollments = await prisma.courseEnrollment.findMany({
      where: {
        studentId: student.id,
        status: { in: [EnrollmentStatus.ENROLLED, EnrollmentStatus.COMPLETED] },
      },
      select: { sectionId: true },
      distinct: ["sectionId"],
    });

    andConditions.push({
      sectionId: { in: enrollments.map((item) => item.sectionId) },
    });
  }

  if (query.searchTerm) {
    andConditions.push({
      title: {
        contains: String(query.searchTerm).trim(),
        mode: "insensitive",
      },
    });
  }

  if (query.sectionId) {
    andConditions.push({ sectionId: String(query.sectionId) });
  }

  if (query.type) {
    andConditions.push({ type: query.type as ExamType });
  }

  if (query.status) {
    andConditions.push({ status: query.status as ExamStatus });
  }

  const where: ExamWhereInput =
    andConditions.length > 0 ? { AND: andConditions } : {};

  const [data, total] = await Promise.all([
    prisma.exam.findMany({
      where,
      skip,
      take: limit,
        orderBy: { [sortBy]: sortOrder },
      include: {
        section: {
          select: {
            id: true,
            sectionName: true,
            course: { select: { code: true, title: true } },
          },
        },
        instructor: {
          include: {
            user: {
              select: {
                firstName: true,
                lastName: true,
                email: true,
              },
            },
          },
        },
      },
    }),
    prisma.exam.count({ where }),
  ]);

  return {
    data,
    meta: buildPaginationMeta(page, limit, total),
  };
};

const getSingleExam = async (examId: string, requestUser: RequestUser) => {
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    include: {
      section: {
        select: {
          id: true,
          sectionName: true,
          course: { select: { id: true, code: true, title: true } },
        },
      },
      instructor: {
        include: {
          user: {
            select: {
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      },
      marks: {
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
        },
      },
    },
  });

  if (!exam) {
    throw new AppError(httpStatus.NOT_FOUND, "Exam not found.");
  }

  if (requestUser.role === Role.STUDENT) {
    const student = await resolveStudentProfile(requestUser.userId);
    await assertStudentEnrolledInExamSection(student.id, exam.sectionId);

    return {
      ...exam,
      marks: exam.marks.filter((mark) => mark.studentId === student.id),
    };
  }

  return exam;
};

const updateExam = async (
  examId: string,
  payload: IUpdateExamPayload,
  requestUser: RequestUser,
) => {
  const existingExam = await prisma.exam.findUnique({ where: { id: examId } });

  if (!existingExam) {
    throw new AppError(httpStatus.NOT_FOUND, "Exam not found to update.");
  }

  if (requestUser.role === Role.INSTRUCTOR) {
    const instructor = await prisma.instructorProfile.findFirst({
      where: { userId: requestUser.userId, status: "ACTIVE" },
      select: { id: true },
    });

    if (instructor?.id !== existingExam.instructorId) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        "You can only update exams assigned to you.",
      );
    }
  }

  const examDate = payload.examDate ? new Date(payload.examDate) : undefined;
  if (examDate && Number.isNaN(examDate.getTime())) {
    throw new AppError(httpStatus.BAD_REQUEST, "Exam date is invalid.");
  }

  return prisma.exam.update({
    where: { id: examId },
    data: {
      title: payload.title?.trim(),
      type: payload.type,
      status: payload.status,
      totalMarks: payload.totalMarks,
      weightage: payload.weightage,
      examDate,
      startTime: payload.startTime,
      endTime: payload.endTime,
      roomNumber:
        payload.roomNumber !== undefined
          ? payload.roomNumber?.trim() || null
          : undefined,
      sectionId: payload.sectionId,
      instructorId: payload.instructorId,
    },
    include: {
      section: { select: { id: true, sectionName: true } },
      instructor: {
        include: {
          user: {
            select: { firstName: true, lastName: true, email: true },
          },
        },
      },
    },
  });
};

const deleteExam = async (examId: string, requestUser: RequestUser) => {
  const exam = await prisma.exam.findUnique({ where: { id: examId } });

  if (!exam) {
    throw new AppError(httpStatus.NOT_FOUND, "Exam not found to delete.");
  }

  if (requestUser.role === Role.INSTRUCTOR) {
    const instructor = await prisma.instructorProfile.findFirst({
      where: { userId: requestUser.userId, status: "ACTIVE" },
      select: { id: true },
    });

    if (instructor?.id !== exam.instructorId) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        "You can only delete exams assigned to you.",
      );
    }
  }

  if (exam.status === ExamStatus.PUBLISHED) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "A published exam cannot be deleted.",
    );
  }

  await prisma.exam.delete({ where: { id: examId } });

  return null;
};

const submitExamMarks = async (
  examId: string,
  requestUser: RequestUser,
  payload: ISubmitExamMarksPayload,
) => {
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    select: { id: true, sectionId: true, status: true, instructorId: true },
  });

  if (!exam) {
    throw new AppError(httpStatus.NOT_FOUND, "Exam not found.");
  }

  if (exam.status === ExamStatus.PUBLISHED) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Published exams cannot be modified.",
    );
  }

  const requestingInstructor = await prisma.instructorProfile.findFirst({
    where: { userId: requestUser.userId },
    select: { id: true },
  });

  if (
    requestUser.role === Role.INSTRUCTOR &&
    requestingInstructor?.id !== exam.instructorId
  ) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You can only submit marks for exams assigned to you.",
    );
  }

  // ExamMark.submittedById references InstructorProfile, not User. Staff
  // accounts without an instructor profile fall back to the exam's instructor.
  const submittedById = requestingInstructor?.id ?? exam.instructorId;

  const results = await Promise.all(
    payload.marks.map(async (record: IExamMarkPayload) => {
      const enrollment = await prisma.courseEnrollment.findFirst({
        where: {
          sectionId: exam.sectionId,
          studentId: record.studentId,
          status: EnrollmentStatus.ENROLLED,
        },
        select: { id: true },
      });

      if (!enrollment) {
        throw new AppError(
          httpStatus.BAD_REQUEST,
          `Student ${record.studentId} is not enrolled in this exam section.`,
        );
      }

      return prisma.examMark.upsert({
        where: {
          examId_studentId: {
            examId,
            studentId: record.studentId,
          },
        },
        update: {
          obtainedMarks: record.obtainedMarks,
          isAbsent: record.isAbsent ?? false,
          remarks: record.remarks?.trim() || null,
          submittedById,
        },
        create: {
          examId,
          studentId: record.studentId,
          obtainedMarks: record.obtainedMarks,
          isAbsent: record.isAbsent ?? false,
          remarks: record.remarks?.trim() || null,
          submittedById,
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
        },
      });
    }),
  );

  return results;
};

const getExamMarks = async (examId: string, requestUser: RequestUser) => {
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    select: { id: true, sectionId: true },
  });

  if (!exam) {
    throw new AppError(httpStatus.NOT_FOUND, "Exam not found.");
  }

  const where: { examId: string; studentId?: string } = { examId };

  if (requestUser.role === Role.STUDENT) {
    const student = await resolveStudentProfile(requestUser.userId);
    await assertStudentEnrolledInExamSection(student.id, exam.sectionId);
    where.studentId = student.id;
  }

  return prisma.examMark.findMany({
    where,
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
        include: {
          user: {
            select: {
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
};

export const ExamService = {
  createExam,
  getAllExams,
  getSingleExam,
  updateExam,
  deleteExam,
  submitExamMarks,
  getExamMarks,
};
