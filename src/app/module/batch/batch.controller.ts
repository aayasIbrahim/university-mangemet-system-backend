import httpStatus from "http-status";
import type { Request, Response } from "express";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { BatchService } from "./batch.service";

const createBatch = catchAsync(async (req: Request, res: Response) => {
  const result = await BatchService.createBatch(req.body);

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Batch created successfully!",
    data: result,
  });
});

const getAllBatches = catchAsync(async (req: Request, res: Response) => {
  const result = await BatchService.getAllBatches(req.query);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Batches fetched successfully!",
    meta: result.meta,
    data: result.data,
  });
});

const getSingleBatch = catchAsync(async (req: Request, res: Response) => {
  const { batchId } = req.params;
  const result = await BatchService.getSingleBatch(batchId as string);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Batch fetched successfully!",
    data: result,
  });
});

const getBatchStudents = catchAsync(async (req: Request, res: Response) => {
  const { batchId } = req.params;
  const result = await BatchService.getBatchStudents(
    batchId as string,
    req.query,
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Batch students fetched successfully!",
    meta: result.meta,
    data: result.data,
  });
});

const updateBatch = catchAsync(async (req: Request, res: Response) => {
  const { batchId } = req.params;
  const result = await BatchService.updateBatch(
    batchId as string,
    req.body,
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Batch updated successfully!",
    data: result,
  });
});

const deleteBatch = catchAsync(async (req: Request, res: Response) => {
  const { batchId } = req.params;
  await BatchService.deleteBatch(batchId as string);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Batch deleted successfully!",
    data: null,
  });
});

const promoteBatch = catchAsync(async (req: Request, res: Response) => {
  const { batchId } = req.params;
  const result = await BatchService.promoteBatch(batchId as string);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: `Batch promoted from semester ${result.previousSemester} to ${result.currentSemester} successfully!`,
    data: result,
  });
});

const graduateBatch = catchAsync(async (req: Request, res: Response) => {
  const { batchId } = req.params;
  const result = await BatchService.graduateBatch(batchId as string);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Batch graduated successfully!",
    data: result,
  });
});

export const BatchController = {
  createBatch,
  getAllBatches,
  getSingleBatch,
  getBatchStudents,
  updateBatch,
  deleteBatch,
  promoteBatch,
  graduateBatch,
};
