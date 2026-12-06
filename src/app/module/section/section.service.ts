import httpStatus from "http-status";
import { SectionWhereInput } from "../../../generated/prisma/models";
import { prisma } from "../../lib/prisma";
import { IQuery } from "../../interfaces";
import { AppError } from "../../utils/AppError";
import {
  ICreateSectionPayload,
  IUpdateSectionPayload,
} from "./section.interface";
import {
  buildPaginationMeta,
  getPagination,
} from "../../utils/pagination";
import { ensureUniqueSection, sectionInclude, validateCourseAndSemester } from "./section.utils";



const createSection = async (payload: ICreateSectionPayload) => {
  const sectionName = payload.sectionName.trim().toUpperCase();
  const roomNumber = payload.roomNumber?.trim() || null;

  await validateCourseAndSemester(payload.courseId, payload.semesterId);
  await ensureUniqueSection(payload.courseId, payload.semesterId, sectionName);

  return prisma.section.create({
    data: {
      sectionName,
      capacity: payload.capacity ?? 40,
      roomNumber,
      courseId: payload.courseId,
      semesterId: payload.semesterId,
      isActive: payload.isActive ?? true,
    },
    include: sectionInclude,
  });
};

const getAllSections = async (query: IQuery) => {
  const { page, limit, skip, sortBy, sortOrder } = getPagination({
    query,
    allowedSortFields: [
      "sectionName",
      "capacity",
      "roomNumber",
      "isActive",
      "createdAt",
      "updatedAt",
    ],
    defaultSortBy: "sectionName",
    defaultSortOrder: "asc",
  });
  const andConditions: SectionWhereInput[] = [{ isDeleted: false }];

  if (query.searchTerm) {
    andConditions.push({
      sectionName: {
        contains: String(query.searchTerm).trim(),
        mode: "insensitive",
      },
    });
  }
  if (query.courseId) andConditions.push({ courseId: String(query.courseId) });
  if (query.semesterId)
    andConditions.push({ semesterId: String(query.semesterId) });
  if (query.isActive !== undefined) {
    andConditions.push({ isActive: String(query.isActive) === "true" });
  }

  const where: SectionWhereInput = { AND: andConditions };
  const [data, total] = await Promise.all([
    prisma.section.findMany({
      where,
      skip,
      take: limit,
      orderBy: { [sortBy]: sortOrder },
      include: sectionInclude,
    }),
    prisma.section.count({ where }),
  ]);

  return {
    data,
    meta: buildPaginationMeta(page, limit, total),
  };
};

const getSingleSection = async (id: string) => {
  const section = await prisma.section.findFirst({
    where: { id, isDeleted: false },
    include: sectionInclude,
  });

  if (!section) throw new AppError(httpStatus.NOT_FOUND, "Section not found.");
  return section;
};

const updateSection = async (id: string, payload: IUpdateSectionPayload) => {
  const existingSection = await prisma.section.findFirst({
    where: { id, isDeleted: false },
  });

  if (!existingSection) {
    throw new AppError(httpStatus.NOT_FOUND, "Section not found to update.");
  }

  const courseId = payload.courseId ?? existingSection.courseId;
  const semesterId = payload.semesterId ?? existingSection.semesterId;
  const sectionName =
    payload.sectionName?.trim().toUpperCase() ?? existingSection.sectionName;
  const roomNumber =
    payload.roomNumber !== undefined
      ? payload.roomNumber.trim() || null
      : existingSection.roomNumber;

  await validateCourseAndSemester(courseId, semesterId);
  await ensureUniqueSection(courseId, semesterId, sectionName, id);

  return prisma.section.update({
    where: { id },
    data: {
      sectionName,
      capacity: payload.capacity,
      roomNumber,
      courseId,
      semesterId,
      isActive: payload.isActive,
    },
    include: sectionInclude,
  });
};

const deleteSection = async (id: string) => {
  const section = await prisma.section.findFirst({
    where: { id, isDeleted: false },
  });

  if (!section)
    throw new AppError(httpStatus.NOT_FOUND, "Section not found to delete.");

  return prisma.section.update({
    where: { id },
    data: { isDeleted: true, isActive: false, deletedAt: new Date() },
  });
};

export const SectionService = {
  createSection,
  getAllSections,
  getSingleSection,
  updateSection,
  deleteSection,
};
