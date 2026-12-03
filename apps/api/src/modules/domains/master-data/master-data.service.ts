import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  accounts,
  and,
  asc,
  branches,
  currencies,
  desc,
  eq,
  inArray,
  isNull,
  itemCategories,
  items,
  or,
  partners,
  priceListItems,
  priceLists,
  sql,
  taxRates,
  unitsOfMeasure,
  uomConversions,
} from '@erp/database';
import {
  type CreateItemCategoryDto,
  type CreateItemDto,
  type CreatePartnerDto,
  type CreateUomDto,
  type DecimalValue,
  roundMoney,
  roundQty,
  roundRate,
  toDecimal,
} from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  type DbExecutor,
  DRIZZLE_DB,
  type ErpDatabase,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import {
  assertBranchAccess,
  assertRecordScope,
} from '../../../common/guards/scope.guard';
import { AuditService } from '../../core/audit/audit.service';
import { CustomFieldsService } from '../../core/custom-fields/custom-fields.service';
import type {
  CreatePriceListInput,
  CreateUomConversionInput,
  ListItemsQueryDto,
  ListPartnersQueryDto,
  ListPriceListsQueryDto,
  UpdateItemCategoryDto,
  UpdateItemDto,
  UpdatePartnerDto,
  UpdatePriceListDto,
} from './master-data.dto';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

function escapeLikePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, '\\$&')}%`;
}

function resolveAllowedBranchIds(ctx: RequestContextData): string[] {
  return (
    ctx.allowedBranchIds ?? (ctx.activeBranchId ? [ctx.activeBranchId] : [])
  );
}

export interface ConvertToBaseQtyInput {
  companyId: string;
  itemId: string;
  uomId?: string;
  qty: DecimalValue;
  unitCost?: DecimalValue;
}

export interface ConvertToBaseQtyResult {
  baseUomId: string;
  baseQty: string;
  baseUnitCost?: string;
  conversionFactor: string;
}

export interface ResolveItemUnitPriceInput {
  companyId: string;
  priceListId?: string;
  priceListType: 'SALES' | 'PURCHASE';
  currencyCode?: string;
  itemId: string;
  uomId?: string;
  qty: DecimalValue;
  date: string;
}

export interface ResolveItemUnitPriceResult {
  unitPrice: string;
  source: 'PRICE_LIST' | 'ITEM_DEFAULT';
  priceListId?: string;
}

@Injectable()
export class MasterDataService {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly auditService: AuditService,
    private readonly customFieldsService: CustomFieldsService,
  ) {}

  // =========================================================================
  // Units of Measure & Conversions
  // =========================================================================

  async listUoms(ctx: RequestContextData, includeInactive = false) {
    const conditions: SqlCondition[] = [
      eq(unitsOfMeasure.companyId, ctx.companyId),
    ];
    if (!includeInactive) {
      conditions.push(eq(unitsOfMeasure.isActive, true));
    }
    return this.db
      .select()
      .from(unitsOfMeasure)
      .where(and(...conditions))
      .orderBy(asc(unitsOfMeasure.code));
  }

  async createUom(ctx: RequestContextData, dto: CreateUomDto) {
    const [existing] = await this.db
      .select({ id: unitsOfMeasure.id })
      .from(unitsOfMeasure)
      .where(
        and(
          eq(unitsOfMeasure.companyId, ctx.companyId),
          eq(unitsOfMeasure.code, dto.code),
        ),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(`UoM code '${dto.code}' already exists`);
    }

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(unitsOfMeasure)
        .values({
          companyId: ctx.companyId,
          code: dto.code,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          isBase: dto.isBase,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create UoM');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'unit_of_measure',
        entityId: created.id,
        action: 'CREATE',
        afterData: { code: created.code, isBase: created.isBase },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async listUomConversions(
    ctx: RequestContextData,
    filter: {
      fromUomId?: string;
      toUomId?: string;
      includeInactive?: boolean;
    } = {},
  ) {
    const conditions: SqlCondition[] = [
      eq(uomConversions.companyId, ctx.companyId),
    ];
    if (!filter.includeInactive) {
      conditions.push(eq(uomConversions.isActive, true));
    }
    if (filter.fromUomId) {
      conditions.push(eq(uomConversions.fromUomId, filter.fromUomId));
    }
    if (filter.toUomId) {
      conditions.push(eq(uomConversions.toUomId, filter.toUomId));
    }

    return this.db
      .select()
      .from(uomConversions)
      .where(and(...conditions))
      .orderBy(asc(uomConversions.createdAt));
  }

  async createUomConversion(
    ctx: RequestContextData,
    dto: CreateUomConversionInput,
  ) {
    if (dto.fromUomId === dto.toUomId) {
      throw new UnprocessableEntityException(
        'fromUomId and toUomId must be different UoMs',
      );
    }

    if (toDecimal(dto.conversionFactor).lte(0)) {
      throw new UnprocessableEntityException(
        'conversionFactor must be greater than zero',
      );
    }

    const uomRows = await this.db
      .select({ id: unitsOfMeasure.id })
      .from(unitsOfMeasure)
      .where(
        and(
          eq(unitsOfMeasure.companyId, ctx.companyId),
          inArray(unitsOfMeasure.id, [dto.fromUomId, dto.toUomId]),
        ),
      );

    if (uomRows.length !== 2) {
      throw new NotFoundException(
        'Both fromUomId and toUomId must exist in the active company',
      );
    }

    const [existing] = await this.db
      .select({ id: uomConversions.id })
      .from(uomConversions)
      .where(
        and(
          eq(uomConversions.companyId, ctx.companyId),
          eq(uomConversions.fromUomId, dto.fromUomId),
          eq(uomConversions.toUomId, dto.toUomId),
        ),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(
        'UoM conversion for this from/to pair already exists',
      );
    }

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(uomConversions)
        .values({
          companyId: ctx.companyId,
          fromUomId: dto.fromUomId,
          toUomId: dto.toUomId,
          conversionFactor: roundRate(dto.conversionFactor),
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create UoM conversion');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'uom_conversion',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          fromUomId: created.fromUomId,
          toUomId: created.toUomId,
          conversionFactor: created.conversionFactor,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  // =========================================================================
  // Item Categories
  // =========================================================================

  private async validateCategoryAccounts(
    txOrDb: DbExecutor,
    companyId: string,
    accountIds: Array<string | null | undefined>,
  ): Promise<void> {
    const distinctIds = Array.from(
      new Set(accountIds.filter((id): id is string => Boolean(id))),
    );
    if (distinctIds.length === 0) {
      return;
    }

    const rows = await txOrDb
      .select({
        id: accounts.id,
        isGroup: accounts.isGroup,
        isActive: accounts.isActive,
      })
      .from(accounts)
      .where(
        and(eq(accounts.companyId, companyId), inArray(accounts.id, distinctIds)),
      );

    if (rows.length !== distinctIds.length) {
      throw new NotFoundException(
        'One or more GL accounts do not exist in the active company',
      );
    }

    for (const acc of rows) {
      if (acc.isGroup) {
        throw new UnprocessableEntityException(
          `Category GL account '${acc.id}' cannot be a group/summary account`,
        );
      }
      if (!acc.isActive) {
        throw new UnprocessableEntityException(
          `Category GL account '${acc.id}' is inactive`,
        );
      }
    }
  }

  async listCategories(ctx: RequestContextData, includeInactive = false) {
    const conditions: SqlCondition[] = [
      eq(itemCategories.companyId, ctx.companyId),
    ];
    if (!includeInactive) {
      conditions.push(eq(itemCategories.isActive, true));
    }

    return this.db
      .select()
      .from(itemCategories)
      .where(and(...conditions))
      .orderBy(asc(itemCategories.code));
  }

  async createCategory(ctx: RequestContextData, dto: CreateItemCategoryDto) {
    const [existing] = await this.db
      .select({ id: itemCategories.id })
      .from(itemCategories)
      .where(
        and(
          eq(itemCategories.companyId, ctx.companyId),
          eq(itemCategories.code, dto.code),
        ),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(
        `Item category code '${dto.code}' already exists`,
      );
    }

    if (dto.parentId) {
      const [parent] = await this.db
        .select({ id: itemCategories.id })
        .from(itemCategories)
        .where(
          and(
            eq(itemCategories.id, dto.parentId),
            eq(itemCategories.companyId, ctx.companyId),
          ),
        )
        .limit(1);
      if (!parent) {
        throw new NotFoundException(
          'Parent category not found in active company',
        );
      }
    }

    await this.validateCategoryAccounts(this.db, ctx.companyId, [
      dto.inventoryAccountId,
      dto.cogsAccountId,
      dto.revenueAccountId,
    ]);

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(itemCategories)
        .values({
          companyId: ctx.companyId,
          parentId: dto.parentId ?? null,
          code: dto.code,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          inventoryAccountId: dto.inventoryAccountId ?? null,
          cogsAccountId: dto.cogsAccountId ?? null,
          revenueAccountId: dto.revenueAccountId ?? null,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create item category');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'item_category',
        entityId: created.id,
        action: 'CREATE',
        afterData: { code: created.code, nameEn: created.nameEn },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async updateCategory(
    ctx: RequestContextData,
    id: string,
    dto: UpdateItemCategoryDto,
  ) {
    const [existing] = await this.db
      .select()
      .from(itemCategories)
      .where(
        and(
          eq(itemCategories.id, id),
          eq(itemCategories.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Item category not found');
    }

    if (dto.code && dto.code !== existing.code) {
      const [dup] = await this.db
        .select({ id: itemCategories.id })
        .from(itemCategories)
        .where(
          and(
            eq(itemCategories.companyId, ctx.companyId),
            eq(itemCategories.code, dto.code),
          ),
        )
        .limit(1);
      if (dup) {
        throw new ConflictException(
          `Item category code '${dto.code}' already exists`,
        );
      }
    }

    if (dto.parentId !== undefined && dto.parentId !== null) {
      if (dto.parentId === id) {
        throw new UnprocessableEntityException(
          'Item category cannot be its own parent',
        );
      }
      const allCats = await this.db
        .select({ id: itemCategories.id, parentId: itemCategories.parentId })
        .from(itemCategories)
        .where(eq(itemCategories.companyId, ctx.companyId));
      const byId = new Map(allCats.map((c) => [c.id, c]));
      if (!byId.has(dto.parentId)) {
        throw new NotFoundException(
          'Parent category not found in active company',
        );
      }
      let cursor: string | null | undefined = dto.parentId;
      const visited = new Set<string>([id]);
      while (cursor) {
        if (visited.has(cursor)) {
          throw new UnprocessableEntityException(
            'Item category parent hierarchy cannot contain cycles',
          );
        }
        visited.add(cursor);
        cursor = byId.get(cursor)?.parentId;
      }
    }

    await this.validateCategoryAccounts(this.db, ctx.companyId, [
      dto.inventoryAccountId,
      dto.cogsAccountId,
      dto.revenueAccountId,
    ]);

    return withTransaction(this.db, async (tx) => {
      const [updated] = await tx
        .update(itemCategories)
        .set({
          ...(dto.code !== undefined ? { code: dto.code } : {}),
          ...(dto.nameEn !== undefined ? { nameEn: dto.nameEn } : {}),
          ...(dto.nameAr !== undefined ? { nameAr: dto.nameAr } : {}),
          ...(dto.parentId !== undefined ? { parentId: dto.parentId } : {}),
          ...(dto.inventoryAccountId !== undefined
            ? { inventoryAccountId: dto.inventoryAccountId }
            : {}),
          ...(dto.cogsAccountId !== undefined
            ? { cogsAccountId: dto.cogsAccountId }
            : {}),
          ...(dto.revenueAccountId !== undefined
            ? { revenueAccountId: dto.revenueAccountId }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(itemCategories.id, id),
            eq(itemCategories.companyId, ctx.companyId),
          ),
        )
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'item_category',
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

  // =========================================================================
  // Items
  // =========================================================================

  private async validateItemRefs(
    txOrDb: DbExecutor,
    companyId: string,
    refs: {
      baseUomId?: string;
      categoryId?: string | null;
      defaultTaxId?: string | null;
    },
  ): Promise<void> {
    if (refs.baseUomId) {
      const [uom] = await txOrDb
        .select({ id: unitsOfMeasure.id })
        .from(unitsOfMeasure)
        .where(
          and(
            eq(unitsOfMeasure.id, refs.baseUomId),
            eq(unitsOfMeasure.companyId, companyId),
          ),
        )
        .limit(1);
      if (!uom) {
        throw new NotFoundException('Base UoM not found in active company');
      }
    }

    if (refs.categoryId) {
      const [cat] = await txOrDb
        .select({ id: itemCategories.id })
        .from(itemCategories)
        .where(
          and(
            eq(itemCategories.id, refs.categoryId),
            eq(itemCategories.companyId, companyId),
          ),
        )
        .limit(1);
      if (!cat) {
        throw new NotFoundException(
          'Item category not found in active company',
        );
      }
    }

    if (refs.defaultTaxId) {
      const [tax] = await txOrDb
        .select({ id: taxRates.id })
        .from(taxRates)
        .where(
          and(
            eq(taxRates.id, refs.defaultTaxId),
            eq(taxRates.companyId, companyId),
          ),
        )
        .limit(1);
      if (!tax) {
        throw new NotFoundException('Tax rate not found in active company');
      }
    }
  }

  async listItems(ctx: RequestContextData, query: ListItemsQueryDto) {
    const conditions: SqlCondition[] = [eq(items.companyId, ctx.companyId)];

    if (query.categoryId) {
      conditions.push(eq(items.categoryId, query.categoryId));
    }
    if (query.itemType) {
      conditions.push(eq(items.itemType, query.itemType));
    }
    if (query.isActive !== undefined) {
      conditions.push(eq(items.isActive, query.isActive));
    }
    if (query.search) {
      const pattern = escapeLikePattern(query.search);
      const searchCond = or(
        sql`${items.sku} ILIKE ${pattern}`,
        sql`${items.barcode} ILIKE ${pattern}`,
        sql`${items.nameEn} ILIKE ${pattern}`,
        sql`${items.nameAr} ILIKE ${pattern}`,
      );
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [countRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(items)
      .where(whereClause);

    const rows = await this.db
      .select()
      .from(items)
      .where(whereClause)
      .orderBy(asc(items.sku))
      .limit(query.pageSize)
      .offset(offset);

    return {
      items: rows,
      total: Number(countRow?.count ?? rows.length),
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getItemById(ctx: RequestContextData, id: string) {
    return this.getItemOrThrow(this.db, ctx.companyId, id);
  }

  async createItem(ctx: RequestContextData, dto: CreateItemDto) {
    const [existing] = await this.db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.companyId, ctx.companyId), eq(items.sku, dto.sku)))
      .limit(1);

    if (existing) {
      throw new ConflictException(`Item SKU '${dto.sku}' already exists`);
    }

    await this.validateItemRefs(this.db, ctx.companyId, {
      baseUomId: dto.baseUomId,
      categoryId: dto.categoryId,
      defaultTaxId: dto.defaultTaxId,
    });

    return withTransaction(this.db, async (tx) => {
      const validatedCustomData =
        await this.customFieldsService.validateCustomData(
          tx,
          ctx.companyId,
          'item',
          dto.customData ?? {},
        );

      const [created] = await tx
        .insert(items)
        .values({
          companyId: ctx.companyId,
          sku: dto.sku,
          barcode: dto.barcode ?? null,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          descriptionEn: dto.descriptionEn ?? null,
          descriptionAr: dto.descriptionAr ?? null,
          categoryId: dto.categoryId ?? null,
          baseUomId: dto.baseUomId,
          itemType: dto.itemType,
          standardCost: roundMoney(dto.standardCost),
          salePrice: roundMoney(dto.salePrice),
          defaultTaxId: dto.defaultTaxId ?? null,
          allowNegativeStock: dto.allowNegativeStock,
          customData: validatedCustomData,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create item');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'item',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          sku: created.sku,
          itemType: created.itemType,
          standardCost: created.standardCost,
          salePrice: created.salePrice,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async updateItem(ctx: RequestContextData, id: string, dto: UpdateItemDto) {
    const existing = await this.getItemOrThrow(this.db, ctx.companyId, id);

    if (dto.sku && dto.sku !== existing.sku) {
      const [dup] = await this.db
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.companyId, ctx.companyId), eq(items.sku, dto.sku)))
        .limit(1);
      if (dup) {
        throw new ConflictException(`Item SKU '${dto.sku}' already exists`);
      }
    }

    await this.validateItemRefs(this.db, ctx.companyId, {
      baseUomId: dto.baseUomId,
      categoryId: dto.categoryId,
      defaultTaxId: dto.defaultTaxId,
    });

    return withTransaction(this.db, async (tx) => {
      const validatedCustomData =
        dto.customData !== undefined
          ? await this.customFieldsService.validateCustomData(
              tx,
              ctx.companyId,
              'item',
              dto.customData,
            )
          : undefined;

      const [updated] = await tx
        .update(items)
        .set({
          ...(dto.sku !== undefined ? { sku: dto.sku } : {}),
          ...(dto.barcode !== undefined ? { barcode: dto.barcode } : {}),
          ...(dto.nameEn !== undefined ? { nameEn: dto.nameEn } : {}),
          ...(dto.nameAr !== undefined ? { nameAr: dto.nameAr } : {}),
          ...(dto.descriptionEn !== undefined
            ? { descriptionEn: dto.descriptionEn }
            : {}),
          ...(dto.descriptionAr !== undefined
            ? { descriptionAr: dto.descriptionAr }
            : {}),
          ...(dto.categoryId !== undefined
            ? { categoryId: dto.categoryId }
            : {}),
          ...(dto.baseUomId !== undefined ? { baseUomId: dto.baseUomId } : {}),
          ...(dto.itemType !== undefined ? { itemType: dto.itemType } : {}),
          ...(dto.standardCost !== undefined
            ? { standardCost: roundMoney(dto.standardCost) }
            : {}),
          ...(dto.salePrice !== undefined
            ? { salePrice: roundMoney(dto.salePrice) }
            : {}),
          ...(dto.defaultTaxId !== undefined
            ? { defaultTaxId: dto.defaultTaxId }
            : {}),
          ...(dto.allowNegativeStock !== undefined
            ? { allowNegativeStock: dto.allowNegativeStock }
            : {}),
          ...(validatedCustomData !== undefined
            ? { customData: validatedCustomData }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(items.id, id), eq(items.companyId, ctx.companyId)))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'item',
        entityId: id,
        action: 'UPDATE',
        beforeData: {
          sku: existing.sku,
          salePrice: existing.salePrice,
          isActive: existing.isActive,
        },
        afterData: {
          sku: updated?.sku,
          salePrice: updated?.salePrice,
          isActive: updated?.isActive,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return updated;
    });
  }

  // =========================================================================
  // Partners
  // =========================================================================

  private async validatePartnerRefs(
    txOrDb: DbExecutor,
    companyId: string,
    refs: {
      branchId?: string | null;
      arAccountId?: string | null;
      apAccountId?: string | null;
    },
  ): Promise<void> {
    if (refs.branchId) {
      const [branch] = await txOrDb
        .select({ id: branches.id })
        .from(branches)
        .where(
          and(
            eq(branches.id, refs.branchId),
            eq(branches.companyId, companyId),
          ),
        )
        .limit(1);
      if (!branch) {
        throw new NotFoundException('Branch not found in active company');
      }
    }

    const accountIds = [refs.arAccountId, refs.apAccountId].filter(
      (id): id is string => Boolean(id),
    );
    if (accountIds.length > 0) {
      const distinctIds = Array.from(new Set(accountIds));
      const rows = await txOrDb
        .select({ id: accounts.id, isGroup: accounts.isGroup })
        .from(accounts)
        .where(
          and(
            eq(accounts.companyId, companyId),
            inArray(accounts.id, distinctIds),
          ),
        );
      if (rows.length !== distinctIds.length) {
        throw new NotFoundException(
          'AR/AP account not found in active company',
        );
      }
      for (const acc of rows) {
        if (acc.isGroup) {
          throw new UnprocessableEntityException(
            `Partner GL account '${acc.id}' must be a leaf account`,
          );
        }
      }
    }
  }

  async listPartners(ctx: RequestContextData, query: ListPartnersQueryDto) {
    const conditions: SqlCondition[] = [
      eq(partners.companyId, ctx.companyId),
    ];

    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      const allowed = resolveAllowedBranchIds(ctx);
      if (allowed.length === 0) {
        conditions.push(isNull(partners.branchId));
      } else {
        const branchScopeCond = or(
          isNull(partners.branchId),
          inArray(partners.branchId, allowed),
        );
        if (branchScopeCond) {
          conditions.push(branchScopeCond);
        }
      }
    }

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
      conditions.push(eq(partners.branchId, query.branchId));
    }
    if (query.partnerType) {
      conditions.push(eq(partners.partnerType, query.partnerType));
    }
    if (query.isActive !== undefined) {
      conditions.push(eq(partners.isActive, query.isActive));
    }
    if (query.search) {
      const pattern = escapeLikePattern(query.search);
      const searchCond = or(
        sql`${partners.code} ILIKE ${pattern}`,
        sql`${partners.nameEn} ILIKE ${pattern}`,
        sql`${partners.nameAr} ILIKE ${pattern}`,
        sql`${partners.taxNumber} ILIKE ${pattern}`,
      );
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [countRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(partners)
      .where(whereClause);

    const rows = await this.db
      .select()
      .from(partners)
      .where(whereClause)
      .orderBy(asc(partners.code))
      .limit(query.pageSize)
      .offset(offset);

    return {
      items: rows,
      total: Number(countRow?.count ?? rows.length),
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getPartnerById(ctx: RequestContextData, id: string) {
    const partner = await this.getPartnerOrThrow(this.db, ctx.companyId, id);
    if (partner.branchId) {
      assertBranchAccess(ctx, partner.branchId);
    }
    return partner;
  }

  async createPartner(ctx: RequestContextData, dto: CreatePartnerDto) {
    const resolvedBranchId =
      dto.branchId !== undefined
        ? dto.branchId
        : ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN'
          ? ctx.activeBranchId
          : null;

    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      assertBranchAccess(ctx, resolvedBranchId);
    } else if (resolvedBranchId) {
      assertBranchAccess(ctx, resolvedBranchId);
    }

    const [existing] = await this.db
      .select({ id: partners.id })
      .from(partners)
      .where(
        and(eq(partners.companyId, ctx.companyId), eq(partners.code, dto.code)),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(`Partner code '${dto.code}' already exists`);
    }

    await this.validatePartnerRefs(this.db, ctx.companyId, {
      branchId: resolvedBranchId,
      arAccountId: dto.arAccountId,
      apAccountId: dto.apAccountId,
    });

    return withTransaction(this.db, async (tx) => {
      const validatedCustomData =
        await this.customFieldsService.validateCustomData(
          tx,
          ctx.companyId,
          'partner',
          dto.customData ?? {},
        );

      const [created] = await tx
        .insert(partners)
        .values({
          companyId: ctx.companyId,
          branchId: resolvedBranchId ?? null,
          code: dto.code,
          partnerType: dto.partnerType,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          taxNumber: dto.taxNumber ?? null,
          email: dto.email ?? null,
          phone: dto.phone ?? null,
          addressEn: dto.addressEn ?? null,
          addressAr: dto.addressAr ?? null,
          arAccountId: dto.arAccountId ?? null,
          apAccountId: dto.apAccountId ?? null,
          creditLimit: roundMoney(dto.creditLimit),
          paymentTermsDays: dto.paymentTermsDays,
          customData: validatedCustomData,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create partner');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: created.branchId ?? ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'partner',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          code: created.code,
          partnerType: created.partnerType,
          nameEn: created.nameEn,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async updatePartner(
    ctx: RequestContextData,
    id: string,
    dto: UpdatePartnerDto,
  ) {
    const existing = await this.getPartnerOrThrow(this.db, ctx.companyId, id);
    assertRecordScope(ctx, {
      companyId: existing.companyId,
      branchId: existing.branchId,
      userId: ctx.userId,
    });
    if (dto.branchId !== undefined) {
      assertBranchAccess(ctx, dto.branchId);
    }

    if (dto.code && dto.code !== existing.code) {
      const [dup] = await this.db
        .select({ id: partners.id })
        .from(partners)
        .where(
          and(
            eq(partners.companyId, ctx.companyId),
            eq(partners.code, dto.code),
          ),
        )
        .limit(1);
      if (dup) {
        throw new ConflictException(
          `Partner code '${dto.code}' already exists`,
        );
      }
    }

    await this.validatePartnerRefs(this.db, ctx.companyId, {
      branchId: dto.branchId,
      arAccountId: dto.arAccountId,
      apAccountId: dto.apAccountId,
    });

    return withTransaction(this.db, async (tx) => {
      const validatedCustomData =
        dto.customData !== undefined
          ? await this.customFieldsService.validateCustomData(
              tx,
              ctx.companyId,
              'partner',
              dto.customData,
            )
          : undefined;

      const [updated] = await tx
        .update(partners)
        .set({
          ...(dto.branchId !== undefined ? { branchId: dto.branchId } : {}),
          ...(dto.code !== undefined ? { code: dto.code } : {}),
          ...(dto.partnerType !== undefined
            ? { partnerType: dto.partnerType }
            : {}),
          ...(dto.nameEn !== undefined ? { nameEn: dto.nameEn } : {}),
          ...(dto.nameAr !== undefined ? { nameAr: dto.nameAr } : {}),
          ...(dto.taxNumber !== undefined ? { taxNumber: dto.taxNumber } : {}),
          ...(dto.email !== undefined ? { email: dto.email } : {}),
          ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
          ...(dto.addressEn !== undefined ? { addressEn: dto.addressEn } : {}),
          ...(dto.addressAr !== undefined ? { addressAr: dto.addressAr } : {}),
          ...(dto.arAccountId !== undefined
            ? { arAccountId: dto.arAccountId }
            : {}),
          ...(dto.apAccountId !== undefined
            ? { apAccountId: dto.apAccountId }
            : {}),
          ...(dto.creditLimit !== undefined
            ? { creditLimit: roundMoney(dto.creditLimit) }
            : {}),
          ...(dto.paymentTermsDays !== undefined
            ? { paymentTermsDays: dto.paymentTermsDays }
            : {}),
          ...(validatedCustomData !== undefined
            ? { customData: validatedCustomData }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(partners.id, id), eq(partners.companyId, ctx.companyId)))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: updated?.branchId ?? ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'partner',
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

  // =========================================================================
  // Price Lists
  // =========================================================================

  private async validatePriceListItems(
    txOrDb: DbExecutor,
    companyId: string,
    listItems: CreatePriceListInput['items'],
  ): Promise<void> {
    for (const line of listItems) {
      if (line.validFrom && line.validTo && line.validTo < line.validFrom) {
        throw new UnprocessableEntityException(
          'Price list item validTo must be on or after validFrom',
        );
      }
    }

    if (listItems.length === 0) {
      return;
    }

    const itemIds = Array.from(new Set(listItems.map((i) => i.itemId)));
    const uomIds = Array.from(new Set(listItems.map((i) => i.uomId)));

    const foundItems = await txOrDb
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.companyId, companyId), inArray(items.id, itemIds)));
    if (foundItems.length !== itemIds.length) {
      throw new NotFoundException(
        'One or more price list items do not exist in active company',
      );
    }

    const foundUoms = await txOrDb
      .select({ id: unitsOfMeasure.id })
      .from(unitsOfMeasure)
      .where(
        and(
          eq(unitsOfMeasure.companyId, companyId),
          inArray(unitsOfMeasure.id, uomIds),
        ),
      );
    if (foundUoms.length !== uomIds.length) {
      throw new NotFoundException(
        'One or more price list UoMs do not exist in active company',
      );
    }
  }

  async listPriceLists(
    ctx: RequestContextData,
    query: ListPriceListsQueryDto,
  ) {
    const conditions: SqlCondition[] = [
      eq(priceLists.companyId, ctx.companyId),
    ];

    if (query.priceListType) {
      conditions.push(eq(priceLists.priceListType, query.priceListType));
    }
    if (query.isActive !== undefined) {
      conditions.push(eq(priceLists.isActive, query.isActive));
    }
    if (query.search) {
      const pattern = escapeLikePattern(query.search);
      const searchCond = or(
        sql`${priceLists.code} ILIKE ${pattern}`,
        sql`${priceLists.nameEn} ILIKE ${pattern}`,
        sql`${priceLists.nameAr} ILIKE ${pattern}`,
      );
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [countRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(priceLists)
      .where(whereClause);

    const rows = await this.db
      .select()
      .from(priceLists)
      .where(whereClause)
      .orderBy(asc(priceLists.code))
      .limit(query.pageSize)
      .offset(offset);

    return {
      items: rows,
      total: Number(countRow?.count ?? rows.length),
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getPriceListById(ctx: RequestContextData, id: string) {
    const [header] = await this.db
      .select()
      .from(priceLists)
      .where(and(eq(priceLists.id, id), eq(priceLists.companyId, ctx.companyId)))
      .limit(1);

    if (!header) {
      throw new NotFoundException('Price list not found');
    }

    const listItems = await this.db
      .select()
      .from(priceListItems)
      .where(eq(priceListItems.priceListId, header.id))
      .orderBy(asc(priceListItems.itemId), asc(priceListItems.minQty));

    return {
      ...header,
      items: listItems,
    };
  }

  async createPriceList(ctx: RequestContextData, dto: CreatePriceListInput) {
    const [existing] = await this.db
      .select({ id: priceLists.id })
      .from(priceLists)
      .where(
        and(
          eq(priceLists.companyId, ctx.companyId),
          eq(priceLists.code, dto.code),
        ),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(
        `Price list code '${dto.code}' already exists`,
      );
    }

    const [currency] = await this.db
      .select({ code: currencies.code })
      .from(currencies)
      .where(eq(currencies.code, dto.currencyCode))
      .limit(1);

    if (!currency) {
      throw new NotFoundException(
        `Currency '${dto.currencyCode}' does not exist`,
      );
    }

    await this.validatePriceListItems(this.db, ctx.companyId, dto.items);

    return withTransaction(this.db, async (tx) => {
      const [header] = await tx
        .insert(priceLists)
        .values({
          companyId: ctx.companyId,
          code: dto.code,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          currencyCode: dto.currencyCode,
          priceListType: dto.priceListType,
          isDefault: dto.isDefault,
        })
        .returning();

      if (!header) {
        throw new Error('Failed to create price list');
      }

      let insertedItems: Array<typeof priceListItems.$inferSelect> = [];
      if (dto.items.length > 0) {
        insertedItems = await tx
          .insert(priceListItems)
          .values(
            dto.items.map((line) => ({
              priceListId: header.id,
              itemId: line.itemId,
              uomId: line.uomId,
              minQty: roundQty(line.minQty),
              unitPrice: roundMoney(line.unitPrice),
              validFrom: line.validFrom ?? null,
              validTo: line.validTo ?? null,
            })),
          )
          .returning();
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'price_list',
        entityId: header.id,
        action: 'CREATE',
        afterData: {
          code: header.code,
          currencyCode: header.currencyCode,
          itemCount: insertedItems.length,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        ...header,
        items: insertedItems,
      };
    });
  }

  async updatePriceList(
    ctx: RequestContextData,
    id: string,
    dto: UpdatePriceListDto,
  ) {
    const [existing] = await this.db
      .select()
      .from(priceLists)
      .where(and(eq(priceLists.id, id), eq(priceLists.companyId, ctx.companyId)))
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Price list not found');
    }

    if (dto.code && dto.code !== existing.code) {
      const [dup] = await this.db
        .select({ id: priceLists.id })
        .from(priceLists)
        .where(
          and(
            eq(priceLists.companyId, ctx.companyId),
            eq(priceLists.code, dto.code),
          ),
        )
        .limit(1);
      if (dup) {
        throw new ConflictException(
          `Price list code '${dto.code}' already exists`,
        );
      }
    }

    if (dto.currencyCode) {
      const [currency] = await this.db
        .select({ code: currencies.code })
        .from(currencies)
        .where(eq(currencies.code, dto.currencyCode))
        .limit(1);
      if (!currency) {
        throw new NotFoundException(
          `Currency '${dto.currencyCode}' does not exist`,
        );
      }
    }

    if (dto.items !== undefined) {
      await this.validatePriceListItems(this.db, ctx.companyId, dto.items);
    }

    return withTransaction(this.db, async (tx) => {
      const [updated] = await tx
        .update(priceLists)
        .set({
          ...(dto.code !== undefined ? { code: dto.code } : {}),
          ...(dto.nameEn !== undefined ? { nameEn: dto.nameEn } : {}),
          ...(dto.nameAr !== undefined ? { nameAr: dto.nameAr } : {}),
          ...(dto.currencyCode !== undefined
            ? { currencyCode: dto.currencyCode }
            : {}),
          ...(dto.priceListType !== undefined
            ? { priceListType: dto.priceListType }
            : {}),
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(eq(priceLists.id, id), eq(priceLists.companyId, ctx.companyId)),
        )
        .returning();

      let currentItems: Array<typeof priceListItems.$inferSelect>;
      if (dto.items !== undefined) {
        await tx
          .delete(priceListItems)
          .where(eq(priceListItems.priceListId, id));
        if (dto.items.length > 0) {
          currentItems = await tx
            .insert(priceListItems)
            .values(
              dto.items.map((line) => ({
                priceListId: id,
                itemId: line.itemId,
                uomId: line.uomId,
                minQty: roundQty(line.minQty),
                unitPrice: roundMoney(line.unitPrice),
                validFrom: line.validFrom ?? null,
                validTo: line.validTo ?? null,
              })),
            )
            .returning();
        } else {
          currentItems = [];
        }
      } else {
        currentItems = await tx
          .select()
          .from(priceListItems)
          .where(eq(priceListItems.priceListId, id))
          .orderBy(asc(priceListItems.itemId), asc(priceListItems.minQty));
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'price_list',
        entityId: id,
        action: 'UPDATE',
        beforeData: {
          code: existing.code,
          isActive: existing.isActive,
        },
        afterData: {
          code: updated?.code,
          isActive: updated?.isActive,
          itemCount: currentItems.length,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        ...updated,
        items: currentItems,
      };
    });
  }

  // =========================================================================
  // Exported Domain Helpers (M3 Inventory, M4 Commercial, Verticals)
  // =========================================================================

  async getItemOrThrow(
    txOrDb: DbExecutor,
    companyId: string,
    itemId: string,
  ): Promise<typeof items.$inferSelect> {
    const [item] = await txOrDb
      .select()
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.companyId, companyId)))
      .limit(1);
    if (!item) {
      throw new NotFoundException(
        `Item '${itemId}' not found in active company`,
      );
    }
    return item;
  }

  async getPartnerOrThrow(
    txOrDb: DbExecutor,
    companyId: string,
    partnerId: string,
  ): Promise<typeof partners.$inferSelect> {
    const [partner] = await txOrDb
      .select()
      .from(partners)
      .where(and(eq(partners.id, partnerId), eq(partners.companyId, companyId)))
      .limit(1);
    if (!partner) {
      throw new NotFoundException(
        `Partner '${partnerId}' not found in active company`,
      );
    }
    return partner;
  }

  async getCategoryAccounts(
    txOrDb: DbExecutor,
    companyId: string,
    categoryId: string | null | undefined,
  ): Promise<{
    inventoryAccountId: string | null;
    cogsAccountId: string | null;
    revenueAccountId: string | null;
  }> {
    if (!categoryId) {
      return {
        inventoryAccountId: null,
        cogsAccountId: null,
        revenueAccountId: null,
      };
    }
    const [cat] = await txOrDb
      .select({
        inventoryAccountId: itemCategories.inventoryAccountId,
        cogsAccountId: itemCategories.cogsAccountId,
        revenueAccountId: itemCategories.revenueAccountId,
      })
      .from(itemCategories)
      .where(
        and(
          eq(itemCategories.id, categoryId),
          eq(itemCategories.companyId, companyId),
        ),
      )
      .limit(1);
    return {
      inventoryAccountId: cat?.inventoryAccountId ?? null,
      cogsAccountId: cat?.cogsAccountId ?? null,
      revenueAccountId: cat?.revenueAccountId ?? null,
    };
  }

  async convertToBaseQty(
    txOrDb: DbExecutor,
    input: ConvertToBaseQtyInput,
  ): Promise<ConvertToBaseQtyResult> {
    const item = await this.getItemOrThrow(
      txOrDb,
      input.companyId,
      input.itemId,
    );
    const sourceUomId = input.uomId ?? item.baseUomId;
    const dQty = toDecimal(input.qty);
    const dCost =
      input.unitCost !== undefined ? toDecimal(input.unitCost) : undefined;

    if (sourceUomId === item.baseUomId) {
      return {
        baseUomId: item.baseUomId,
        baseQty: roundQty(dQty),
        baseUnitCost: dCost !== undefined ? roundMoney(dCost) : undefined,
        conversionFactor: '1.000000',
      };
    }

    const [direct] = await txOrDb
      .select()
      .from(uomConversions)
      .where(
        and(
          eq(uomConversions.companyId, input.companyId),
          eq(uomConversions.fromUomId, sourceUomId),
          eq(uomConversions.toUomId, item.baseUomId),
          eq(uomConversions.isActive, true),
        ),
      )
      .limit(1);

    if (direct) {
      const dFactor = toDecimal(direct.conversionFactor);
      return {
        baseUomId: item.baseUomId,
        baseQty: roundQty(dQty.mul(dFactor)),
        baseUnitCost:
          dCost !== undefined ? roundMoney(dCost.div(dFactor)) : undefined,
        conversionFactor: roundRate(dFactor),
      };
    }

    const [inverse] = await txOrDb
      .select()
      .from(uomConversions)
      .where(
        and(
          eq(uomConversions.companyId, input.companyId),
          eq(uomConversions.fromUomId, item.baseUomId),
          eq(uomConversions.toUomId, sourceUomId),
          eq(uomConversions.isActive, true),
        ),
      )
      .limit(1);

    if (inverse) {
      const dInverseFactor = toDecimal(inverse.conversionFactor);
      const effectiveFactor = toDecimal(1).div(dInverseFactor);
      return {
        baseUomId: item.baseUomId,
        baseQty: roundQty(dQty.div(dInverseFactor)),
        baseUnitCost:
          dCost !== undefined
            ? roundMoney(dCost.mul(dInverseFactor))
            : undefined,
        conversionFactor: roundRate(effectiveFactor),
      };
    }

    throw new UnprocessableEntityException(
      `No active UoM conversion configured between UoM '${sourceUomId}' and base UoM '${item.baseUomId}'`,
    );
  }

  async resolveItemUnitPrice(
    txOrDb: DbExecutor,
    input: ResolveItemUnitPriceInput,
  ): Promise<ResolveItemUnitPriceResult> {
    const item = await this.getItemOrThrow(
      txOrDb,
      input.companyId,
      input.itemId,
    );
    const targetUomId = input.uomId ?? item.baseUomId;
    const targetQty = roundQty(input.qty);

    let resolvedListId = input.priceListId;
    if (!resolvedListId) {
      const listConds: SqlCondition[] = [
        eq(priceLists.companyId, input.companyId),
        eq(priceLists.priceListType, input.priceListType),
        eq(priceLists.isDefault, true),
        eq(priceLists.isActive, true),
      ];
      if (input.currencyCode) {
        listConds.push(eq(priceLists.currencyCode, input.currencyCode));
      }
      const [defaultList] = await txOrDb
        .select({ id: priceLists.id })
        .from(priceLists)
        .where(and(...listConds))
        .limit(1);
      resolvedListId = defaultList?.id;
    } else {
      const [header] = await txOrDb
        .select({
          id: priceLists.id,
          code: priceLists.code,
          priceListType: priceLists.priceListType,
          currencyCode: priceLists.currencyCode,
          isActive: priceLists.isActive,
        })
        .from(priceLists)
        .where(
          and(
            eq(priceLists.id, resolvedListId),
            eq(priceLists.companyId, input.companyId),
          ),
        )
        .limit(1);

      if (!header) {
        throw new NotFoundException(
          `Price list '${resolvedListId}' not found in active company`,
        );
      }
      if (!header.isActive) {
        throw new UnprocessableEntityException(
          `Price list '${header.code}' is inactive`,
        );
      }
      if (header.priceListType !== input.priceListType) {
        throw new UnprocessableEntityException(
          `Price list '${header.code}' has type '${header.priceListType}', expected '${input.priceListType}'`,
        );
      }
      if (input.currencyCode && header.currencyCode !== input.currencyCode) {
        throw new UnprocessableEntityException(
          `Price list '${header.code}' currency '${header.currencyCode}' does not match '${input.currencyCode}'`,
        );
      }
    }

    if (resolvedListId) {
      const candidates = await txOrDb
        .select()
        .from(priceListItems)
        .where(
          and(
            eq(priceListItems.priceListId, resolvedListId),
            eq(priceListItems.itemId, item.id),
            eq(priceListItems.uomId, targetUomId),
            sql`${priceListItems.minQty} <= ${targetQty}`,
          ),
        )
        .orderBy(desc(priceListItems.minQty));

      const matched = candidates.find((row) => {
        if (row.validFrom && input.date < row.validFrom) return false;
        if (row.validTo && input.date > row.validTo) return false;
        return true;
      });

      if (matched) {
        return {
          unitPrice: roundMoney(matched.unitPrice),
          source: 'PRICE_LIST',
          priceListId: resolvedListId,
        };
      }
    }

    return {
      unitPrice: roundMoney(
        input.priceListType === 'SALES' ? item.salePrice : item.standardCost,
      ),
      source: 'ITEM_DEFAULT',
    };
  }
}
