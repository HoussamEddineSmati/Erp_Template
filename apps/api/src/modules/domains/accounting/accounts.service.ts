import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { accounts, and, asc, currencies, eq } from '@erp/database';
import type { CreateAccountDto } from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  DRIZZLE_DB,
  type ErpDatabase,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import { AuditService } from '../../core/audit/audit.service';
import type {
  ListAccountsQueryDto,
  UpdateAccountDto,
} from './accounting.dto';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

export type AccountTreeNode = typeof accounts.$inferSelect & {
  children: AccountTreeNode[];
};

@Injectable()
export class AccountsService {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly auditService: AuditService,
  ) {}

  async listAccounts(
    ctx: RequestContextData,
    query: ListAccountsQueryDto = { includeInactive: false },
  ) {
    const conditions: SqlCondition[] = [eq(accounts.companyId, ctx.companyId)];

    if (!query.includeInactive) {
      conditions.push(eq(accounts.isActive, true));
    }
    if (query.accountType) {
      conditions.push(eq(accounts.accountType, query.accountType));
    }
    if (query.isGroup !== undefined) {
      conditions.push(eq(accounts.isGroup, query.isGroup));
    }

    return this.db
      .select()
      .from(accounts)
      .where(and(...conditions))
      .orderBy(asc(accounts.code));
  }

  async getAccountsTree(
    ctx: RequestContextData,
    includeInactive = false,
  ): Promise<AccountTreeNode[]> {
    const rows = await this.listAccounts(ctx, { includeInactive });
    const nodeMap = new Map<string, AccountTreeNode>();
    for (const row of rows) {
      nodeMap.set(row.id, { ...row, children: [] });
    }

    const roots: AccountTreeNode[] = [];
    for (const node of nodeMap.values()) {
      if (node.parentId && nodeMap.has(node.parentId)) {
        nodeMap.get(node.parentId)!.children.push(node);
      } else {
        roots.push(node);
      }
    }

    return roots;
  }

  async createAccount(ctx: RequestContextData, dto: CreateAccountDto) {
    const [existing] = await this.db
      .select({ id: accounts.id })
      .from(accounts)
      .where(
        and(eq(accounts.companyId, ctx.companyId), eq(accounts.code, dto.code)),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(`Account code '${dto.code}' already exists`);
    }

    if (dto.parentId) {
      const [parent] = await this.db
        .select()
        .from(accounts)
        .where(
          and(
            eq(accounts.id, dto.parentId),
            eq(accounts.companyId, ctx.companyId),
          ),
        )
        .limit(1);
      if (!parent) {
        throw new NotFoundException(
          'Parent account not found in active company',
        );
      }
      if (!parent.isGroup) {
        throw new UnprocessableEntityException(
          'Parent account must be a group/summary account (isGroup=true)',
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

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(accounts)
        .values({
          companyId: ctx.companyId,
          code: dto.code,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          accountType: dto.accountType,
          subType: dto.subType ?? null,
          parentId: dto.parentId ?? null,
          isGroup: dto.isGroup,
          requiresPartner: dto.requiresPartner,
          normalBalance: dto.normalBalance,
          currencyCode: dto.currencyCode ?? null,
          isSystem: false,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create account');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'account',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          code: created.code,
          accountType: created.accountType,
          isGroup: created.isGroup,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async updateAccount(
    ctx: RequestContextData,
    id: string,
    dto: UpdateAccountDto,
  ) {
    const [existing] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, id), eq(accounts.companyId, ctx.companyId)))
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Account not found in active company');
    }

    if (existing.isSystem) {
      if (
        (dto.code !== undefined && dto.code !== existing.code) ||
        (dto.accountType !== undefined &&
          dto.accountType !== existing.accountType) ||
        (dto.normalBalance !== undefined &&
          dto.normalBalance !== existing.normalBalance) ||
        (dto.isGroup !== undefined && dto.isGroup !== existing.isGroup) ||
        dto.isActive === false
      ) {
        throw new UnprocessableEntityException(
          'System accounts cannot have structural attributes mutated or be deactivated',
        );
      }
    }

    if (dto.code && dto.code !== existing.code) {
      const [dup] = await this.db
        .select({ id: accounts.id })
        .from(accounts)
        .where(
          and(
            eq(accounts.companyId, ctx.companyId),
            eq(accounts.code, dto.code),
          ),
        )
        .limit(1);
      if (dup) {
        throw new ConflictException(
          `Account code '${dto.code}' already exists`,
        );
      }
    }

    if (dto.parentId !== undefined && dto.parentId !== null) {
      if (dto.parentId === id) {
        throw new UnprocessableEntityException(
          'Account cannot be its own parent',
        );
      }
      const allAccounts = await this.db
        .select({
          id: accounts.id,
          parentId: accounts.parentId,
          isGroup: accounts.isGroup,
        })
        .from(accounts)
        .where(eq(accounts.companyId, ctx.companyId));
      const byId = new Map(allAccounts.map((a) => [a.id, a]));
      const parent = byId.get(dto.parentId);
      if (!parent) {
        throw new NotFoundException(
          'Parent account not found in active company',
        );
      }
      if (!parent.isGroup) {
        throw new UnprocessableEntityException(
          'Parent account must be a group/summary account',
        );
      }
      let cursor: string | null | undefined = dto.parentId;
      const visited = new Set<string>([id]);
      while (cursor) {
        if (visited.has(cursor)) {
          throw new UnprocessableEntityException(
            'Account hierarchy cannot contain cycles',
          );
        }
        visited.add(cursor);
        cursor = byId.get(cursor)?.parentId;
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

    return withTransaction(this.db, async (tx) => {
      const [updated] = await tx
        .update(accounts)
        .set({
          ...(dto.code !== undefined ? { code: dto.code } : {}),
          ...(dto.nameEn !== undefined ? { nameEn: dto.nameEn } : {}),
          ...(dto.nameAr !== undefined ? { nameAr: dto.nameAr } : {}),
          ...(dto.accountType !== undefined
            ? { accountType: dto.accountType }
            : {}),
          ...(dto.subType !== undefined ? { subType: dto.subType } : {}),
          ...(dto.parentId !== undefined ? { parentId: dto.parentId } : {}),
          ...(dto.isGroup !== undefined ? { isGroup: dto.isGroup } : {}),
          ...(dto.requiresPartner !== undefined
            ? { requiresPartner: dto.requiresPartner }
            : {}),
          ...(dto.normalBalance !== undefined
            ? { normalBalance: dto.normalBalance }
            : {}),
          ...(dto.currencyCode !== undefined
            ? { currencyCode: dto.currencyCode }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(accounts.id, id), eq(accounts.companyId, ctx.companyId)))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'account',
        entityId: id,
        action: 'UPDATE',
        beforeData: {
          code: existing.code,
          nameEn: existing.nameEn,
          isActive: existing.isActive,
        },
        afterData: {
          code: updated?.code,
          nameEn: updated?.nameEn,
          isActive: updated?.isActive,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return updated;
    });
  }
}
