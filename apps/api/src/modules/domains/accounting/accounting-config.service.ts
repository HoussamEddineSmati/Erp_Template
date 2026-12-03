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
  currencies,
  desc,
  eq,
  exchangeRates,
  inArray,
  lte,
  taxRates,
} from '@erp/database';
import {
  type CreateExchangeRateDto,
  type CreateTaxRateDto,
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
import { AuditService } from '../../core/audit/audit.service';
import type { ListExchangeRatesQueryDto } from './accounting.dto';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

@Injectable()
export class AccountingConfigService {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly auditService: AuditService,
  ) {}

  async listCurrencies(includeInactive = false) {
    if (includeInactive) {
      return this.db.select().from(currencies).orderBy(asc(currencies.code));
    }
    return this.db
      .select()
      .from(currencies)
      .where(eq(currencies.isActive, true))
      .orderBy(asc(currencies.code));
  }

  async listExchangeRates(
    ctx: RequestContextData,
    query: ListExchangeRatesQueryDto = {},
  ) {
    const conditions: SqlCondition[] = [
      eq(exchangeRates.companyId, ctx.companyId),
    ];
    if (query.fromCurrency) {
      conditions.push(eq(exchangeRates.fromCurrency, query.fromCurrency));
    }
    if (query.toCurrency) {
      conditions.push(eq(exchangeRates.toCurrency, query.toCurrency));
    }
    if (query.effectiveDate) {
      conditions.push(lte(exchangeRates.effectiveDate, query.effectiveDate));
    }

    return this.db
      .select()
      .from(exchangeRates)
      .where(and(...conditions))
      .orderBy(desc(exchangeRates.effectiveDate));
  }

  async createExchangeRate(
    ctx: RequestContextData,
    dto: CreateExchangeRateDto,
  ) {
    if (dto.fromCurrency === dto.toCurrency) {
      throw new UnprocessableEntityException(
        'fromCurrency and toCurrency must differ',
      );
    }
    if (toDecimal(dto.rate).lte(0)) {
      throw new UnprocessableEntityException(
        'Exchange rate must be greater than zero',
      );
    }

    const currencyRows = await this.db
      .select({ code: currencies.code })
      .from(currencies)
      .where(inArray(currencies.code, [dto.fromCurrency, dto.toCurrency]));

    if (currencyRows.length !== 2) {
      throw new NotFoundException(
        'Both fromCurrency and toCurrency must be valid currencies',
      );
    }

    const [existing] = await this.db
      .select({ id: exchangeRates.id })
      .from(exchangeRates)
      .where(
        and(
          eq(exchangeRates.companyId, ctx.companyId),
          eq(exchangeRates.fromCurrency, dto.fromCurrency),
          eq(exchangeRates.toCurrency, dto.toCurrency),
          eq(exchangeRates.effectiveDate, dto.effectiveDate),
        ),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(
        `Exchange rate ${dto.fromCurrency}/${dto.toCurrency} on '${dto.effectiveDate}' already exists`,
      );
    }

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(exchangeRates)
        .values({
          companyId: ctx.companyId,
          fromCurrency: dto.fromCurrency,
          toCurrency: dto.toCurrency,
          rate: roundRate(dto.rate),
          effectiveDate: dto.effectiveDate,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create exchange rate');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'exchange_rate',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          fromCurrency: created.fromCurrency,
          toCurrency: created.toCurrency,
          rate: created.rate,
          effectiveDate: created.effectiveDate,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async resolveExchangeRate(
    txOrDb: DbExecutor,
    companyId: string,
    fromCurrency: string,
    toCurrency: string,
    effectiveDate: string,
  ): Promise<string> {
    if (fromCurrency === toCurrency) {
      return '1.000000';
    }

    const [direct] = await txOrDb
      .select()
      .from(exchangeRates)
      .where(
        and(
          eq(exchangeRates.companyId, companyId),
          eq(exchangeRates.fromCurrency, fromCurrency),
          eq(exchangeRates.toCurrency, toCurrency),
          lte(exchangeRates.effectiveDate, effectiveDate),
        ),
      )
      .orderBy(desc(exchangeRates.effectiveDate))
      .limit(1);

    if (direct) {
      return roundRate(direct.rate);
    }

    const [inverse] = await txOrDb
      .select()
      .from(exchangeRates)
      .where(
        and(
          eq(exchangeRates.companyId, companyId),
          eq(exchangeRates.fromCurrency, toCurrency),
          eq(exchangeRates.toCurrency, fromCurrency),
          lte(exchangeRates.effectiveDate, effectiveDate),
        ),
      )
      .orderBy(desc(exchangeRates.effectiveDate))
      .limit(1);

    if (inverse) {
      return roundRate(toDecimal(1).div(toDecimal(inverse.rate)));
    }

    throw new UnprocessableEntityException(
      `No exchange rate configured for ${fromCurrency} -> ${toCurrency} on or before '${effectiveDate}'`,
    );
  }

  async listTaxRates(ctx: RequestContextData, includeInactive = false) {
    const conditions: SqlCondition[] = [eq(taxRates.companyId, ctx.companyId)];
    if (!includeInactive) {
      conditions.push(eq(taxRates.isActive, true));
    }

    return this.db
      .select()
      .from(taxRates)
      .where(and(...conditions))
      .orderBy(asc(taxRates.code));
  }

  async createTaxRate(ctx: RequestContextData, dto: CreateTaxRateDto) {
    const [existing] = await this.db
      .select({ id: taxRates.id })
      .from(taxRates)
      .where(
        and(eq(taxRates.companyId, ctx.companyId), eq(taxRates.code, dto.code)),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(`Tax rate code '${dto.code}' already exists`);
    }

    const accountIds = Array.from(
      new Set([dto.outputAccountId, dto.inputAccountId]),
    );
    const accRows = await this.db
      .select({
        id: accounts.id,
        isGroup: accounts.isGroup,
        isActive: accounts.isActive,
      })
      .from(accounts)
      .where(
        and(
          eq(accounts.companyId, ctx.companyId),
          inArray(accounts.id, accountIds),
        ),
      );

    if (accRows.length !== accountIds.length) {
      throw new NotFoundException(
        'Tax output/input GL account not found in active company',
      );
    }

    for (const acc of accRows) {
      if (acc.isGroup) {
        throw new UnprocessableEntityException(
          `Tax GL account '${acc.id}' must be a leaf account`,
        );
      }
      if (!acc.isActive) {
        throw new UnprocessableEntityException(
          `Tax GL account '${acc.id}' is inactive`,
        );
      }
    }

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(taxRates)
        .values({
          companyId: ctx.companyId,
          code: dto.code,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          rate: roundRate(dto.rate),
          outputAccountId: dto.outputAccountId,
          inputAccountId: dto.inputAccountId,
          isDefault: dto.isDefault,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create tax rate');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'tax_rate',
        entityId: created.id,
        action: 'CREATE',
        afterData: { code: created.code, rate: created.rate },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async getTaxRateOrThrow(
    txOrDb: DbExecutor,
    companyId: string,
    taxRateId: string,
  ): Promise<typeof taxRates.$inferSelect> {
    const [tax] = await txOrDb
      .select()
      .from(taxRates)
      .where(and(eq(taxRates.id, taxRateId), eq(taxRates.companyId, companyId)))
      .limit(1);

    if (!tax) {
      throw new NotFoundException(
        `Tax rate '${taxRateId}' not found in active company`,
      );
    }
    return tax;
  }
}
