import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  auditLogs,
  desc,
  eq,
  gte,
  inArray,
  lte,
} from '@erp/database';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  type DbExecutor,
  DRIZZLE_DB,
  type ErpDatabase,
} from '../../../common/db/drizzle.tokens';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

export interface AuditLogInput {
  companyId: string;
  branchId?: string | null;
  actorUserId?: string | null;
  entityType: string;
  entityId: string;
  action: string;
  beforeData?: Record<string, unknown> | null;
  afterData?: Record<string, unknown> | null;
  correlationId?: string | null;
  ipAddress?: string | null;
}

export interface AuditQueryFilter {
  entityId?: string;
  entityType?: string;
  action?: string;
  from?: Date;
  to?: Date;
  limit: number;
  offset: number;
}

@Injectable()
export class AuditService {
  constructor(@Inject(DRIZZLE_DB) private readonly db: ErpDatabase) {}

  async log(
    txOrDb: DbExecutor,
    entry: AuditLogInput,
  ): Promise<typeof auditLogs.$inferSelect> {
    const [inserted] = await txOrDb
      .insert(auditLogs)
      .values({
        companyId: entry.companyId,
        branchId: entry.branchId ?? null,
        actorUserId: entry.actorUserId ?? null,
        entityType: entry.entityType,
        entityId: entry.entityId,
        action: entry.action,
        beforeData: entry.beforeData ?? null,
        afterData: entry.afterData ?? null,
        correlationId: entry.correlationId ?? null,
        ipAddress: entry.ipAddress ?? null,
      })
      .returning();

    if (!inserted) {
      throw new Error('Failed to insert immutable audit log record');
    }
    return inserted;
  }

  async query(
    ctx: Pick<
      RequestContextData,
      'companyId' | 'userId' | 'effectiveScope' | 'allowedBranchIds'
    > & { activeBranchId?: string | null },
    filter: AuditQueryFilter,
  ): Promise<Array<typeof auditLogs.$inferSelect>> {
    const conditions: SqlCondition[] = [eq(auditLogs.companyId, ctx.companyId)];

    if (ctx.effectiveScope === 'BRANCH') {
      const allowed =
        ctx.allowedBranchIds ?? (ctx.activeBranchId ? [ctx.activeBranchId] : []);
      if (allowed.length === 0) {
        return [];
      }
      conditions.push(inArray(auditLogs.branchId, allowed));
    } else if (ctx.effectiveScope === 'OWN') {
      conditions.push(eq(auditLogs.actorUserId, ctx.userId));
    }

    if (filter.entityId) {
      conditions.push(eq(auditLogs.entityId, filter.entityId));
    }
    if (filter.entityType) {
      conditions.push(eq(auditLogs.entityType, filter.entityType));
    }
    if (filter.action) {
      conditions.push(eq(auditLogs.action, filter.action));
    }
    if (filter.from) {
      conditions.push(gte(auditLogs.createdAt, filter.from));
    }
    if (filter.to) {
      conditions.push(lte(auditLogs.createdAt, filter.to));
    }

    return this.db
      .select()
      .from(auditLogs)
      .where(and(...conditions))
      .orderBy(desc(auditLogs.createdAt))
      .limit(filter.limit)
      .offset(filter.offset);
  }

  async getEntityHistory(
    ctx: Pick<
      RequestContextData,
      'companyId' | 'userId' | 'effectiveScope' | 'allowedBranchIds'
    > & { activeBranchId?: string | null },
    entityType: string,
    entityId: string,
  ): Promise<Array<typeof auditLogs.$inferSelect>> {
    return this.query(ctx, {
      entityType,
      entityId,
      limit: 100,
      offset: 0,
    });
  }
}
