import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import ejs from "ejs";
import httpStatus from "http-status";
import path from "node:path";
import { AppError } from "../../utils/AppError";
import config from "../../config";
import { prisma } from "../../lib/prisma";
import { redisClient } from "../../lib/redis";
import { transporter } from "../../lib/nodemailer";
import { cloudinary } from "../../lib/cloudinary";
import {
  UserStatus,
  Role,
  StudentApplicationStatus,
  BatchStatus,
} from "../../../generated/prisma/enums";
import { UploadApiResponse } from "cloudinary";
import {
  generateApplicationNo,
  generateZodCompliantPassword,
} from "./studentApplication.utils";
import { IApplyStudentApplication } from "./studentApplication.interface";
import {
  assertOtpAttemptsAllowed,
  registerOtpFailure,
  resetOtpAttempts,
} from "../../utils/otp";

const uploadBufferToCloudinary = (
  buffer: Buffer | undefined,
  mimeType: string,
) =>
  new Promise<UploadApiResponse>((resolve, reject) => {
    cloudinary.uploader
      .upload_stream(
        {
          resource_type:
            mimeType === "application/pdf"
              ? "image"
              : mimeType.startsWith("image/")
                ? "image"
                : "raw",
          folder: "university-management/student-applications",
        },
        (error, result) => {
        if (error) return reject(error);
        if (!result) {
          return reject(
            new AppError(
              httpStatus.INTERNAL_SERVER_ERROR,
              "No result returned from Cloudinary",
            ),
          );
        }
        resolve(result);
        },
      )
      .end(buffer);
  });

const apply = async (
  payload: IApplyStudentApplication,
  resume: Express.Multer.File | null,
  additionalFiles: Express.Multer.File[],
) => {
  const email = payload.user.email.trim().toLowerCase();
  const [existingUser, existingApplication, program, batch] = await Promise.all([
    prisma.user.findUnique({ where: { email }, select: { id: true } }),
    prisma.studentApplication.findUnique({
      where: { email },
      select: { id: true, status: true },
    }),
    prisma.program.findFirst({
      where: {
        id: payload.studentApplication.programId,
        isActive: true,
        isDeleted: false,
      },
      select: { id: true },
    }),
    prisma.batch.findFirst({
      where: {
        id: payload.studentApplication.batchId,
        programId: payload.studentApplication.programId,
        isActive: true,
        isDeleted: false,
        status: { in: [BatchStatus.UPCOMING, BatchStatus.RUNNING] },
      },
      select: { id: true },
    }),
  ]);
  if (existingApplication?.status === StudentApplicationStatus.PENDING)
    throw new AppError(
      httpStatus.CONFLICT,
      "An application is already pending for this email.",
    );
  if (existingApplication?.status === StudentApplicationStatus.APPROVED)
    throw new AppError(
      httpStatus.CONFLICT,
      "An account has already been approved for this email.",
    );
  if (existingUser && !existingApplication)
    throw new AppError(
      httpStatus.CONFLICT,
      "An account already exists with this email.",
    );
  if (!program)
    throw new AppError(httpStatus.NOT_FOUND, "Active program not found.");
  if (!batch)
    throw new AppError(
      httpStatus.NOT_FOUND,
      "Active batch not found for the selected program. Please choose a valid batch.",
    );
  const resumeUploadResult = resume
    ? await uploadBufferToCloudinary(resume.buffer, resume.mimetype)
    : null;

  const additionalFilesUploadResults = await Promise.all(
    additionalFiles.map((file) =>
      uploadBufferToCloudinary(file.buffer, file.mimetype),
    ),
  );

  const randomStudentPassword = generateZodCompliantPassword();
  const applicationNo = generateApplicationNo();
  const passwordHash = await bcrypt.hash(
    randomStudentPassword,
    Number(config.bcrypt_salt_rounds),
  );

  const applicationData = {
    firstName: payload.user.firstName,
    middleName: payload.user.middleName || null,
    lastName: payload.user.lastName,
    email,
    phone: payload.user.phone || null,
    passwordHash,
    programId: payload.studentApplication.programId,
    batchId: payload.studentApplication.batchId,
    address: payload.studentApplication.address,
    emergencyPhone: payload.studentApplication.emergencyPhone || null,
    resume: resumeUploadResult?.secure_url ?? null,
    resumePublicId: resumeUploadResult?.public_id ?? null,
    additionalFiles: additionalFilesUploadResults.map((file) => ({
      url: file.secure_url,
      publicId: file.public_id,
    })),
  };

  let studentApplication: { applicationNo: string; email: string };

  if (existingUser && existingApplication) {
    // A previously rejected applicant is allowed to submit a fresh application.
    studentApplication = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: existingUser.id },
        data: {
          firstName: payload.user.firstName,
          middleName: payload.user.middleName || null,
          lastName: payload.user.lastName,
          phone: payload.user.phone || null,
          password: passwordHash,
          needPasswordChange: true,
          status: UserStatus.ACTIVE,
          isDeleted: false,
          deletedAt: null,
          emailVerified: false,
          emailVerifiedAt: null,
        },
      });

      return tx.studentApplication.update({
        where: { id: existingApplication.id },
        data: {
          ...applicationData,
          status: StudentApplicationStatus.PENDING,
          emailVerified: false,
          verifiedAt: null,
          rejectionReason: null,
          reviewedById: null,
          reviewedAt: null,
        },
        select: {
          applicationNo: true,
          email: true,
        },
      });
    });
  } else {
    const createdUser = await prisma.user.create({
      data: {
        email,
        firstName: payload.user.firstName,
        middleName: payload.user.middleName || null,
        lastName: payload.user.lastName,
        phone: payload.user.phone || null,
        password: passwordHash,
        role: Role.STUDENT,
        needPasswordChange: true,
        status: UserStatus.ACTIVE,

        studentApplication: {
          create: {
            ...applicationData,
            applicationNo,
          },
        },
      },
      include: {
        studentApplication: {
          select: {
            applicationNo: true,
            email: true,
          },
        },
      },
    });

    studentApplication = createdUser.studentApplication!;
  }

  const expirationSeconds = 60 * 60;

  const otpKey = `student-application-otp:${email}`;
  const otpValue = crypto.randomInt(100000, 1000000).toString();

  await redisClient.set(otpKey, otpValue, {
    expiration: {
      type: "EX",
      value: expirationSeconds,
    },
  });

  const tempatePath = path.join(
    process.cwd(),
    "src/app/templates/registration-user-otp.ejs",
  );
  const name = [
    payload.user.firstName,
    payload.user?.middleName,
    payload.user.lastName,
  ]
    .filter(Boolean)
    .join(" ");
  const templateData = {
    name,
    email: payload.user.email,
    otp: otpValue,
    expirationMinutes: expirationSeconds / 60,
  };

  const html = await ejs.renderFile(tempatePath, templateData);

  await transporter.sendMail({
    from: config.email_sender,
    to: payload.user.email,
    subject: "Student Application - Email Verification",
    html,
  });

  return studentApplication;
};

const verifyEmail = async (emailInput: string, otp: string) => {
  const email = emailInput.trim().toLowerCase();
  const application = await prisma.studentApplication.findUnique({
    where: { email },
  });
  if (!application)
    throw new AppError(httpStatus.NOT_FOUND, "Student application not found.");
  if (application.status !== StudentApplicationStatus.PENDING)
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This application is no longer pending.",
    );
  await assertOtpAttemptsAllowed("student-application", email);

  const savedOtp = await redisClient.get(`student-application-otp:${email}`);
  if (!savedOtp || savedOtp !== otp) {
    await registerOtpFailure("student-application", email);
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Invalid or expired OTP.",
    );
  }
  await resetOtpAttempts("student-application", email);
  await redisClient.del(`student-application-otp:${email}`);
  return prisma.studentApplication.update({
    where: { id: application.id },
    data: { emailVerified: true, verifiedAt: new Date() },
    select: {
      applicationNo: true,
      email: true,
      emailVerified: true,
      status: true,
    },
  });
};

const approve = async (applicationId: string, reviewerId: string) =>
  prisma.$transaction(async (tx) => {
    const application = await tx.studentApplication.findUnique({
      where: { id: applicationId },
    });
    if (!application)
      throw new AppError(
        httpStatus.NOT_FOUND,
        "Student application not found.",
      );
    if (!application.emailVerified)
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Applicant email is not verified.",
      );
    if (application.status !== StudentApplicationStatus.PENDING)
      throw new AppError(
        httpStatus.CONFLICT,
        "Application has already been reviewed.",
      );

    if (application.batchId) {
      const batch = await tx.batch.findUnique({
        where: { id: application.batchId },
        select: { id: true, capacity: true, isDeleted: true },
      });

      if (!batch || batch.isDeleted) {
        throw new AppError(
          httpStatus.BAD_REQUEST,
          "The batch linked to this application no longer exists.",
        );
      }

      const assignedStudents = await tx.studentProfile.count({
        where: { batchId: batch.id, isDeleted: false },
      });

      if (assignedStudents >= batch.capacity) {
        throw new AppError(
          httpStatus.CONFLICT,
          "The selected batch is already full. Please choose another batch.",
        );
      }
    }

    let studentIdNo = "";
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const candidate = `STU-${new Date().getFullYear()}-${crypto.randomInt(100000, 1000000)}`;
      const existingProfile = await tx.studentProfile.findUnique({
        where: { studentIdNo: candidate },
        select: { id: true },
      });
      if (!existingProfile) {
        studentIdNo = candidate;
        break;
      }
    }

    if (!studentIdNo) {
      throw new AppError(
        httpStatus.INTERNAL_SERVER_ERROR,
        "Could not generate a unique student ID. Please try again.",
      );
    }

    const user = await tx.user.update({
      where: { id: application.userId },
      data: {
        firstName: application.firstName,
        middleName: application.middleName,
        lastName: application.lastName,
        phone: application.phone,
        password: application.passwordHash,
        role: Role.STUDENT,
        status: UserStatus.ACTIVE,
        isDeleted: false,
        deletedAt: null,
        emailVerified: true,
        emailVerifiedAt: application.verifiedAt || new Date(),
        studentProfile: {
          upsert: {
            create: {
              studentIdNo,
              batchId: application.batchId,
              address: application.address,
              emergencyPhone: application.emergencyPhone,
              programId: application.programId,
            },
            update: {
              studentIdNo,
              batchId: application.batchId,
              address: application.address,
              emergencyPhone: application.emergencyPhone,
              programId: application.programId,
              isDeleted: false,
              deletedAt: null,
            },
          },
        },
      },
      omit: { password: true },
      include: { studentProfile: true },
    });
    await tx.studentApplication.update({
      where: { id: application.id },
      data: {
        status: StudentApplicationStatus.APPROVED,
        reviewedById: reviewerId,
        reviewedAt: new Date(),
      },
    });
    return user;
  });

const reject = async (
  applicationId: string,
  reason: string,
  reviewerId: string,
) => {
  const application = await prisma.studentApplication.findUnique({
    where: { id: applicationId },
  });
  if (!application)
    throw new AppError(httpStatus.NOT_FOUND, "Student application not found.");
  if (application.status !== StudentApplicationStatus.PENDING)
    throw new AppError(
      httpStatus.CONFLICT,
      "Application has already been reviewed.",
    );

  return prisma.studentApplication.update({
    where: { id: applicationId },
    data: {
      status: StudentApplicationStatus.REJECTED,
      rejectionReason: reason,
      reviewedById: reviewerId,
      reviewedAt: new Date(),
    },
    select: {
      applicationNo: true,
      email: true,
      status: true,
      rejectionReason: true,
    },
  });
};
const getAll = () =>
  prisma.studentApplication.findMany({
    orderBy: { createdAt: "desc" },
    include: { program: { select: { name: true, code: true } } },
  });

const getResume = async (applicationId: string) => {
  const application = await prisma.studentApplication.findUnique({
    where: { id: applicationId },
    select: {
      applicationNo: true,
      resume: true,
    },
  });

  if (!application)
    throw new AppError(httpStatus.NOT_FOUND, "Student application not found.");
  if (!application.resume)
    throw new AppError(httpStatus.NOT_FOUND, "Resume file not found.");

  return application;
};

export const StudentApplicationService = {
  apply,
  verifyEmail,
  approve,
  reject,
  getAll,
  getResume,
};
