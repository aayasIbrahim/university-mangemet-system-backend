import httpStatus from "http-status";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../utils/AppError";
import { Role, UserStatus } from "../../../generated/prisma/enums";

type PageQuery = { page?: number; limit?: number };

const getPagination = (query: PageQuery) => {
  const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
  const page = Math.max(Number(query.page) || 1, 1);
  return { limit, page, skip: (page - 1) * limit };
};

const userSelect = {
  id: true,
  email: true,
  firstName: true,
  middleName: true,
  lastName: true,
  phone: true,
  role: true,
  status: true,
  isActive: true,
  emailVerified: true,
  createdAt: true,
  updatedAt: true,
} as const;

const listUsers = async (
  query: PageQuery & { searchTerm?: string; role?: string; status?: string },
) => {
  const { page, limit, skip } = getPagination(query);
  const where = {
    isDeleted: false,
    ...(query.role && { role: query.role as Role }),
    ...(query.status && { status: query.status as UserStatus }),
    ...(query.searchTerm && {
      OR: [
        {
          email: {
            contains: query.searchTerm.trim(),
            mode: "insensitive" as const,
          },
        },
        {
          firstName: {
            contains: query.searchTerm.trim(),
            mode: "insensitive" as const,
          },
        },
        {
          lastName: {
            contains: query.searchTerm.trim(),
            mode: "insensitive" as const,
          },
        },
      ],
    }),
  };
  const [data, total] = await Promise.all([
    prisma.user.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      select: userSelect,
    }),
    prisma.user.count({ where }),
  ]);
  return {
    data,
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
};

const updateUserRole = async (
  targetId: string,
  nextRole: Role,
  actorId: string,
  auditContext: { ipAddress?: string; userAgent?: string },
) => {
  if (targetId === actorId)
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "You cannot change your own role.",
    );
  return prisma.$transaction(async (tx) => {
    const current = await tx.user.findUnique({
      where: { id: targetId },
      select: { ...userSelect, isDeleted: true },
    });
    if (!current || current.isDeleted)
      throw new AppError(httpStatus.NOT_FOUND, "User not found.");
    if (current.role === nextRole) return current;
    if (current.role === Role.SUPER_ADMIN) {
      const superAdminCount = await tx.user.count({
        where: {
          role: Role.SUPER_ADMIN,
          isDeleted: false,
          status: UserStatus.ACTIVE,
        },
      });
      if (superAdminCount <= 1)
        throw new AppError(
          httpStatus.CONFLICT,
          "The last active super admin cannot be demoted.",
        );
    }
    const updated = await tx.user.update({
      where: { id: targetId },
      data: { role: nextRole },
      select: userSelect,
    });
    await tx.auditLog.create({
      data: {
        actorId,
        action: "USER_ROLE_UPDATED",
        entity: "User",
        entityId: targetId,
        before: { role: current.role },
        after: { role: nextRole },
        ...auditContext,
      },
    });
    return updated;
  });
};

const getDashboardStats = async () => {
  const [
    usersByRole,
    usersByStatus,
    invoiceSummary,
    paymentSummary,
    recentUsers,
  ] = await Promise.all([
    prisma.user.groupBy({
      by: ["role"],
      where: { isDeleted: false },
      _count: { _all: true },
    }),
    prisma.user.groupBy({
      by: ["status"],
      where: { isDeleted: false },
      _count: { _all: true },
    }),
    prisma.invoice.aggregate({
      _count: { _all: true },
      _sum: { totalAmount: true, paidAmount: true, dueAmount: true },
    }),
    prisma.payment.aggregate({
      where: { isVerified: true },
      _count: { _all: true },
      _sum: { amountPaid: true },
    }),
    prisma.user.findMany({
      where: { isDeleted: false },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: userSelect,
    }),
  ]);
  return {
    users: {
      total: usersByRole.reduce((sum, item) => sum + item._count._all, 0),
      byRole: usersByRole,
      byStatus: usersByStatus,
    },
    invoices: invoiceSummary,
    verifiedPayments: paymentSummary,
    recentUsers,
  };
};

type AnalyticsPeriod = "7d" | "30d" | "90d" | "12m";

const toDistribution = (rows: Array<{ status: string; _count: { _all: number } }>) =>
  rows.map((row) => ({
    label: row.status,
    value: row._count._all,
  }));

const getAnalytics = async (period: AnalyticsPeriod = "30d") => {
  const now = new Date();
  const start = new Date(now);

  if (period === "12m") {
    start.setUTCMonth(start.getUTCMonth() - 11, 1);
    start.setUTCHours(0, 0, 0, 0);
  } else {
    const days = Number.parseInt(period, 10);
    start.setUTCDate(start.getUTCDate() - (days - 1));
    start.setUTCHours(0, 0, 0, 0);
  }

  const dateFilter = { gte: start, lte: now };
  const [
    users,
    applications,
    enrollments,
    payments,
    invoicesByStatus,
    applicationsByStatus,
    enrollmentsByStatus,
  ] = await Promise.all([
    prisma.user.findMany({
      where: { isDeleted: false, createdAt: dateFilter },
      select: { createdAt: true },
    }),
    prisma.studentApplication.findMany({
      where: { createdAt: dateFilter },
      select: { createdAt: true },
    }),
    prisma.courseEnrollment.findMany({
      where: { enrolledAt: dateFilter },
      select: { enrolledAt: true },
    }),
    prisma.payment.findMany({
      where: { isVerified: true, paidAt: dateFilter },
      select: { paidAt: true, amountPaid: true },
    }),
    prisma.invoice.groupBy({
      by: ["status"],
      _count: { _all: true },
    }),
    prisma.studentApplication.groupBy({
      by: ["status"],
      _count: { _all: true },
    }),
    prisma.courseEnrollment.groupBy({
      by: ["status"],
      _count: { _all: true },
    }),
  ]);

  const monthly = period === "12m";
  const buckets: string[] = [];
  const bucketKey = (date: Date) =>
    monthly
      ? `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`
      : `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;

  if (monthly) {
    const cursor = new Date(start);
    while (cursor <= now) {
      buckets.push(bucketKey(cursor));
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
    }
  } else {
    const cursor = new Date(start);
    while (cursor <= now) {
      buckets.push(bucketKey(cursor));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }

  const totals = Object.fromEntries(
    buckets.map((bucket) => [
      bucket,
      { users: 0, applications: 0, enrollments: 0, revenue: 0, payments: 0 },
    ]),
  ) as Record<string, { users: number; applications: number; enrollments: number; revenue: number; payments: number }>;

  for (const row of users) totals[bucketKey(row.createdAt)]!.users++;
  for (const row of applications) totals[bucketKey(row.createdAt)]!.applications++;
  for (const row of enrollments) totals[bucketKey(row.enrolledAt)]!.enrollments++;
  for (const row of payments) {
    const bucket = totals[bucketKey(row.paidAt)]!;
    bucket.payments++;
    bucket.revenue += row.amountPaid / 100;
  }

  const timeSeries = buckets.map((date) => ({
    date,
    ...totals[date],
  }));

  return {
    period,
    range: { start: start.toISOString(), end: now.toISOString() },
    timeSeries,
    distributions: {
      invoiceStatus: toDistribution(invoicesByStatus),
      applicationStatus: toDistribution(applicationsByStatus),
      enrollmentStatus: toDistribution(enrollmentsByStatus),
    },
  };
};

const getAuditLogs = async (
  query: PageQuery & { action?: string; entity?: string; entityId?: string },
) => {
  const { page, limit, skip } = getPagination(query);
  const where = {
    ...(query.action && { action: query.action as never }),
    ...(query.entity && { entity: query.entity }),
    ...(query.entityId && { entityId: query.entityId }),
  };
  const [data, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        actor: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            role: true,
          },
        },
      },
    }),
    prisma.auditLog.count({ where }),
  ]);
  return {
    data,
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
};

export const AdminService = {
  listUsers,
  updateUserRole,
  getDashboardStats,
  getAnalytics,
  getAuditLogs,
};
