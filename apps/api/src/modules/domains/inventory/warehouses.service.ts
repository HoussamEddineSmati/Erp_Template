import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, branches, eq, inArray, warehouses } from '@erp/database';
import type { CreateWarehouseDto } from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  type DbExecutor,
  DRIZZLE_DB,
  type ErpDatabase,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import { assertBranchAccess } from '../../../common/guards/scope.guard';
import { AuditService } from '../../core/audit/audit.service';
import type {
  ListWarehousesQueryDto,
  UpdateWarehouseDto,
} from './inventory.dto';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

function resolveAllowedBranchIds(ctx: RequestContextData): string[] {
  return (
    ctx.allowedBranchIds ?? (ctx.activeBranchId ? [ctx.activeBranchId] : [])
  );
}

@Injectable()
export class WarehousesService {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly auditService: AuditService,
  ) {}

  async listWarehouses(
    ctx: RequestContextData,
    query: ListWarehousesQueryDto = { includeInactive: false },
  ) {
    const conditions: SqlCondition[] = [
      eq(warehouses.companyId, ctx.companyId),
    ];

    if (!query.includeInactive) {
      conditions.push(eq(warehouses.isActive, true));
    }

    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      const allowed = resolveAllowedBranchIds(ctx);
      if (allowed.length === 0) {
        return [];
      }
      conditions.push(inArray(warehouses.branchId, allowed));
    }

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
      conditions.push(eq(warehouses.branchId, query.branchId));
    }

    return this.db
      .select()
      .from(warehouses)
      .where(and(...conditions))
      .orderBy(asc(warehouses.code));
  }

  async createWarehouse(ctx: RequestContextData, dto: CreateWarehouseDto) {
    assertBranchAccess(ctx, dto.branchId);

    const [branch] = await this.db
      .select({ id: branches.id })
      .from(branches)
      .where(
        and(
          eq(branches.id, dto.branchId),
          eq(branches.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!branch) {
      throw new NotFoundException(
        `Branch '${dto.branchId}' not found in active company`,
      );
    }

    const [existing] = await this.db
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(
        and(
          eq(warehouses.companyId, ctx.companyId),
          eq(warehouses.code, dto.code),
        ),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(
        `Warehouse code '${dto.code}' already exists`,
      );
    }

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(warehouses)
        .values({
          companyId: ctx.companyId,
          branchId: dto.branchId,
          code: dto.code,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          isDefault: dto.isDefault,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create warehouse');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: created.branchId,
        actorUserId: ctx.userId,
        entityType: 'warehouse',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          code: created.code,
          branchId: created.branchId,
          isDefault: created.isDefault,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async updateWarehouse(
    ctx: RequestContextData,
    id: string,
    dto: UpdateWarehouseDto,
  ) {
    const existing = await this.getWarehouseOrThrow(this.db, ctx.companyId, id);
    assertBranchAccess(ctx, existing.branchId);

    if (dto.branchId && dto.branchId !== existing.branchId) {
      assertBranchAccess(ctx, dto.branchId);
      const [branch] = await this.db
        .select({ id: branches.id })
        .from(branches)
        .where(
          and(
            eq(branches.id, dto.branchId),
            eq(branches.companyId, ctx.companyId),
          ),
        )
        .limit(1);
      if (!branch) {
        throw new NotFoundException(
          `Branch '${dto.branchId}' not found in active company`,
        );
      }
    }

    if (dto.code && dto.code !== existing.code) {
      const [dup] = await this.db
        .select({ id: warehouses.id })
        .from(warehouses)
        .where(
          and(
            eq(warehouses.companyId, ctx.companyId),
            eq(warehouses.code, dto.code),
          ),
        )
        .limit(1);
      if (dup) {
        throw new ConflictException(
          `Warehouse code '${dto.code}' already exists`,
        );
      }
    }

    return withTransaction(this.db, async (tx) => {
      const [updated] = await tx
        .update(warehouses)
        .set({
          ...(dto.branchId !== undefined ? { branchId: dto.branchId } : {}),
          ...(dto.code !== undefined ? { code: dto.code } : {}),
          ...(dto.nameEn !== undefined ? { nameEn: dto.nameEn } : {}),
          ...(dto.nameAr !== undefined ? { nameAr: dto.nameAr } : {}),
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(warehouses.id, id),
            eq(warehouses.companyId, ctx.companyId),
          ),
        )
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: updated?.branchId ?? existing.branchId,
        actorUserId: ctx.userId,
        entityType: 'warehouse',
        entityId: id,
        action: 'UPDATE',
        beforeData: {
          code: existing.code,
          isActive: existing.isActive,
        },
        afterData: {
          code: updated?.code,
          isActive: updated?.isActive,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return updated;
    });
  }

  async getWarehouseOrThrow(
    txOrDb: DbExecutor,
    companyId: string,
    warehouseId: string,
  ): Promise<typeof warehouses.$inferSelect> {
    const [wh] = await txOrDb
      .select()
      .from(warehouses)
      .where(
        and(
          eq(warehouses.id, warehouseId),
          eq(warehouses.companyId, companyId),
        ),
      )
      .limit(1);

    if (!wh) {
      throw new NotFoundException(
        `Warehouse '${warehouseId}' not found in active company`,
      );
    }
    return wh;
  }
}
