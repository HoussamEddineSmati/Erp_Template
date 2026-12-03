import * as fs from 'node:fs';
import path from 'node:path';
import {
  BadRequestException,
  ForbiddenException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase } from '../common/db/drizzle.tokens';
import { AttachmentsService } from '../modules/core/attachments/attachments.service';
import { LocalFsStorageProvider } from '../modules/core/attachments/local-fs-storage.provider';
import { AuditService } from '../modules/core/audit/audit.service';
import { NotificationsService } from '../modules/core/notifications/notifications.service';

describe('Audit, Attachments & Notifications (F12 & F14)', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const branchId = '22222222-2222-4222-8222-222222222222';
  const user1 = '44444444-4444-4444-8444-444444444444';
  const user2 = '55555555-5555-4555-8555-555555555555';

  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  });

  const ctx: RequestContextData = {
    userId: user1,
    email: 'admin@erp.local',
    companyId,
    activeBranchId: branchId,
    branchId,
    allowedBranchIds: null,
    roleIds: [],
    roles: ['ADMIN'],
    permissions: ['*:*:*'],
    effectiveScope: 'ALL',
    dataScope: 'ALL',
    locale: 'en',
    correlationId: 'corr-1',
  };

  it('AuditService.log inserts immutable audit row and BRANCH scope with empty branches returns []', async () => {
    const insertedValues: unknown[] = [];
    const mockDb = {
      insert: vi.fn(() => ({
        values: vi.fn((vals: unknown) => {
          insertedValues.push(vals);
          return {
            returning: vi.fn(async () => [{ id: 'aud-1', ...(vals as object) }]),
          };
        }),
      })),
    } as unknown as ErpDatabase;

    const audit = new AuditService(mockDb);
    const created = await audit.log(mockDb, {
      companyId,
      branchId,
      actorUserId: user1,
      entityType: 'sales_invoice',
      entityId: 'inv-1',
      action: 'POST',
      afterData: { grandTotal: '115.0000' },
    });

    expect(created.id).toBe('aud-1');
    expect(insertedValues).toHaveLength(1);

    const emptyBranchResult = await audit.query(
      {
        companyId,
        userId: user1,
        effectiveScope: 'BRANCH',
        allowedBranchIds: [],
      },
      { limit: 10, offset: 0 },
    );
    expect(emptyBranchResult).toEqual([]);
  });

  it('LocalFsStorageProvider stores/reads/deletes safely and blocks path traversal', async () => {
    const baseDir = await fs.promises.mkdtemp(
      path.join(__dirname, '.tmp-fs-test-'),
    );
    tempDirs.push(baseDir);

    const provider = new LocalFsStorageProvider(baseDir);
    await expect(
      provider.putObject('../../etc/passwd', Buffer.from('bad'), 'text/plain'),
    ).rejects.toThrow(BadRequestException);

    await provider.putObject(
      `${companyId}/partner/p1/note.txt`,
      Buffer.from('hello-erp'),
      'text/plain',
    );
    const stream = await provider.getObjectStream(
      `${companyId}/partner/p1/note.txt`,
    );
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    expect(Buffer.concat(chunks).toString('utf8')).toBe('hello-erp');

    await provider.deleteObject(`${companyId}/partner/p1/note.txt`);
  });

  it('AttachmentsService rejects disallowed MIME types, validates branch ownership before upload, and sanitizes traversal filenames', async () => {
    const putObject = vi.fn(async () => undefined);
    let branchLookupResult: Array<{ id: string }> = [{ id: branchId }];
    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => branchLookupResult),
          })),
        })),
      })),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          insert: vi.fn(() => ({
            values: vi.fn((vals: Record<string, unknown>) => ({
              returning: vi.fn(async () => [{ id: 'att-1', ...vals }]),
            })),
          })),
        };
        return fn(tx);
      }),
    } as unknown as ErpDatabase;

    const service = new AttachmentsService(
      mockDb,
      {
        driver: 'LOCAL',
        putObject,
        getObjectStream: vi.fn(),
        deleteObject: vi.fn(async () => undefined),
      },
      { log: vi.fn() } as unknown as AuditService,
    );

    await expect(
      service.upload(
        ctx,
        {
          originalname: 'malware.exe',
          mimetype: 'application/x-msdownload',
          size: 16,
          buffer: Buffer.from('MZ-executable'),
        },
        { entityType: 'partner', entityId: 'p-1' },
      ),
    ).rejects.toThrow(UnsupportedMediaTypeException);

    const saved = await service.upload(
      ctx,
      {
        originalname: '../../etc/passwd',
        mimetype: 'text/plain',
        size: 4,
        buffer: Buffer.from('safe'),
      },
      { entityType: 'partner', entityId: 'p-1' },
    );

    expect(saved.fileName).not.toContain('..');
    expect(saved.storageKey).not.toContain('..');
    expect(putObject).toHaveBeenCalledTimes(1);

    const branchScopedCtx: RequestContextData = {
      ...ctx,
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      allowedBranchIds: [branchId],
      activeBranchId: branchId,
      branchId,
    };
    const otherBranchId = '99999999-9999-4999-8999-999999999999';

    await expect(
      service.upload(
        branchScopedCtx,
        {
          originalname: 'doc.txt',
          mimetype: 'text/plain',
          size: 4,
          buffer: Buffer.from('safe'),
        },
        { entityType: 'partner', entityId: 'p-1', branchId: otherBranchId },
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(putObject).toHaveBeenCalledTimes(1);

    // ALL-scoped caller passing a foreign/missing branchId -> BadRequestException BEFORE putObject
    branchLookupResult = [];
    await expect(
      service.upload(
        ctx,
        {
          originalname: 'foreign-branch.txt',
          mimetype: 'text/plain',
          size: 4,
          buffer: Buffer.from('safe'),
        },
        { entityType: 'partner', entityId: 'p-1', branchId: otherBranchId },
      ),
    ).rejects.toThrow(BadRequestException);
    expect(putObject).toHaveBeenCalledTimes(1);

    const nullBranchDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [
              {
                id: 'att-null-branch',
                companyId,
                branchId: null,
                fileName: 'shared.txt',
                mimeType: 'text/plain',
                storageKey: 'k',
                uploadedByUserId: user1,
              },
            ]),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const branchAttachmentSvc = new AttachmentsService(
      nullBranchDb,
      {
        driver: 'LOCAL',
        putObject: vi.fn(),
        getObjectStream: vi.fn(),
        deleteObject: vi.fn(),
      },
      { log: vi.fn() } as unknown as AuditService,
    );

    await expect(
      branchAttachmentSvc.download(branchScopedCtx, 'att-null-branch'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      branchAttachmentSvc.remove(branchScopedCtx, 'att-null-branch'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('NotificationsService treats dispatcher failures as non-fatal and blocks cross-user markAsRead (403)', async () => {
    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [
              { id: 'notif-1', companyId, userId: user2, isRead: false },
            ]),
          })),
        })),
      })),
      insert: vi.fn(() => ({
        values: vi.fn((vals: Record<string, unknown>) => ({
          returning: vi.fn(async () => [{ id: 'notif-1', ...vals }]),
        })),
      })),
    } as unknown as ErpDatabase;

    const failingDispatcher = {
      dispatch: vi.fn(async () => {
        throw new Error('SMTP offline');
      }),
    };

    const service = new NotificationsService(mockDb, failingDispatcher);

    const created = await service.notifyUser(mockDb, {
      companyId,
      userId: user1,
      titleEn: 'Alert',
      titleAr: 'تنبيه',
      bodyEn: 'Body EN',
      bodyAr: 'Body AR',
    });
    expect(created.id).toBe('notif-1');
    expect(failingDispatcher.dispatch).toHaveBeenCalledTimes(1);

    await expect(service.markAsRead(ctx, 'notif-1')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('AttachmentsService.list and AuditService.query enforce activeBranchId fallback when effectiveScope is BRANCH/OWN and allowedBranchIds is null', async () => {
    const otherBranchId = '99999999-9999-4999-8999-999999999999';
    const capturedWheres: string[] = [];

    function extractBoundValues(node: unknown): string {
      const seen = new WeakSet<object>();
      const collected: string[] = [];

      function walk(cur: unknown): void {
        if (cur === null || cur === undefined) {
          return;
        }
        if (
          typeof cur === 'string' ||
          typeof cur === 'number' ||
          typeof cur === 'boolean'
        ) {
          collected.push(String(cur));
          return;
        }
        if (Array.isArray(cur)) {
          for (const item of cur) {
            walk(item);
          }
          return;
        }
        if (typeof cur === 'object') {
          if (seen.has(cur)) {
            return;
          }
          seen.add(cur);
          const rec = cur as {
            queryChunks?: unknown[];
            value?: unknown;
          };
          if (Array.isArray(rec.queryChunks)) {
            for (const chunk of rec.queryChunks) {
              walk(chunk);
            }
          }
          if ('value' in rec && rec.value !== undefined) {
            walk(rec.value);
          }
        }
      }

      walk(node);
      return collected.join('|');
    }

    const attListSelect = vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn((whereClause: unknown) => {
          capturedWheres.push(extractBoundValues(whereClause));
          return {
            orderBy: vi.fn(async () => [
              { id: 'att-branch-a', companyId, branchId },
            ]),
          };
        }),
      })),
    }));

    const attService = new AttachmentsService(
      { select: attListSelect } as unknown as ErpDatabase,
      {
        driver: 'LOCAL',
        putObject: vi.fn(),
        getObjectStream: vi.fn(),
        deleteObject: vi.fn(),
      },
      { log: vi.fn() } as unknown as AuditService,
    );

    const branchNullAllowedCtx: RequestContextData = {
      ...ctx,
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      allowedBranchIds: null,
      activeBranchId: branchId,
      branchId,
    };

    const attRows = await attService.list(branchNullAllowedCtx, {});
    expect(attRows).toHaveLength(1);
    expect(attListSelect).toHaveBeenCalledTimes(1);
    expect(capturedWheres[0]).toContain(branchId);
    expect(capturedWheres[0]).not.toContain(otherBranchId);

    const ownNullAllowedCtx: RequestContextData = {
      ...branchNullAllowedCtx,
      effectiveScope: 'OWN',
      dataScope: 'OWN',
    };
    await attService.list(ownNullAllowedCtx, {});
    expect(attListSelect).toHaveBeenCalledTimes(2);
    expect(capturedWheres[1]).toContain(branchId);
    expect(capturedWheres[1]).toContain(user1);

    const branchNoActiveCtx: RequestContextData = {
      ...branchNullAllowedCtx,
      activeBranchId: null,
      branchId: null,
    };
    expect(await attService.list(branchNoActiveCtx, {})).toEqual([]);
    expect(attListSelect).toHaveBeenCalledTimes(2);

    const auditWheres: string[] = [];
    const auditSelect = vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn((whereClause: unknown) => {
          auditWheres.push(extractBoundValues(whereClause));
          return {
            orderBy: vi.fn(() => ({
              limit: vi.fn(() => ({
                offset: vi.fn(async () => [
                  { id: 'aud-branch-a', companyId, branchId },
                ]),
              })),
            })),
          };
        }),
      })),
    }));

    const auditService = new AuditService({
      select: auditSelect,
    } as unknown as ErpDatabase);

    const auditRows = await auditService.query(branchNullAllowedCtx, {
      limit: 10,
      offset: 0,
    });
    expect(auditRows).toHaveLength(1);
    expect(auditSelect).toHaveBeenCalledTimes(1);
    expect(auditWheres[0]).toContain(branchId);

    expect(
      await auditService.query(branchNoActiveCtx, { limit: 10, offset: 0 }),
    ).toEqual([]);
    expect(auditSelect).toHaveBeenCalledTimes(1);
  });
});
