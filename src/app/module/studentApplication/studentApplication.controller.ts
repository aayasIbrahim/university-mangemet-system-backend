import type { Request, Response } from "express";
import httpStatus from "http-status";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { StudentApplicationService } from "./studentApplication.service";
import { StudentApplicationValidation } from "./studentApplication.validation";
import { AppError } from "../../utils/AppError";
import config from "../../config";

const apply = catchAsync(async (req: Request, res: Response) => {
  const files = req.files as { [fieldname: string]: Express.Multer.File[] };
  const resume = files?.["resume"] ? files["resume"][0] : null;
  const additionalFiles = files?.["additionalFiles"] || [];

  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(req.body.data ?? "");
  } catch {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Application data must be a valid JSON string in the 'data' field.",
    );
  }

  const zodValidationResult =
    StudentApplicationValidation.apply.safeParse(parsedPayload);

  if (!zodValidationResult.success) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      zodValidationResult.error.issues[0].message,
    );
  }
  const payload = zodValidationResult.data;
  const result = await StudentApplicationService.apply(
    payload,
    resume,
    additionalFiles,
  );
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Student application submitted successfully.",
    data: result,
  });
});
const verifyEmail = catchAsync(async (req: Request, res: Response) =>
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Application email verified.",
    data: await StudentApplicationService.verifyEmail(
      req.body.email,
      req.body.otp,
    ),
  }),
);
const approve = catchAsync(async (req: Request, res: Response) =>
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Student application approved.",
    data: await StudentApplicationService.approve(
      req.body.applicationId,
      req.user!.userId,
    ),
  }),
);
const reject = catchAsync(async (req: Request, res: Response) =>
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Student application rejected.",
    data: await StudentApplicationService.reject(
      req.body.applicationId,
      req.body.reason,
      req.user!.userId,
    ),
  }),
);
const getAll = catchAsync(async (req: Request, res: Response) => {
  const applications = await StudentApplicationService.getAll();
  const baseUrl = (
    config.bak_url || `${req.protocol}://${req.get("host")}`
  ).replace(/\/$/, "");

  const data = applications.map((application) => ({
    ...application,
    resumePreviewUrl: application.resume
      ? `${baseUrl}/api/v1/student-applications/${application.id}/resume`
      : null,
    resumeDownloadUrl: application.resume
      ? `${baseUrl}/api/v1/student-applications/${application.id}/resume?download=true`
      : null,
  }));

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Student applications fetched successfully.",
    data,
  });
});

const getResume = catchAsync(async (req: Request, res: Response) => {
  const application = await StudentApplicationService.getResume(
    String(req.params.applicationId),
  );

  if (!application.resume) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "No resume is available for this application.",
    );
  }

  const upstream = await fetch(application.resume);
  if (!upstream.ok) {
    throw new AppError(
      httpStatus.BAD_GATEWAY,
      "The stored resume could not be retrieved.",
    );
  }

  const contentType =
    upstream.headers.get("content-type") || "application/octet-stream";
  const isPdf = contentType.includes("application/pdf");
  const fileName = `${application.applicationNo}-resume${isPdf ? ".pdf" : ""}`;
  const download = req.query.download === "true";

  res.setHeader("Content-Type", contentType);
  res.setHeader(
    "Content-Disposition",
    `${download ? "attachment" : "inline"}; filename="${fileName}"`,
  );
  res.setHeader("Cache-Control", "private, max-age=300");
  res.send(Buffer.from(await upstream.arrayBuffer()));
});

export const StudentApplicationController = {
  apply,
  verifyEmail,
  approve,
  reject,
  getAll,
  getResume,
};
