import crypto from 'node:crypto';
import path from 'node:path';
import type { Readable } from 'node:stream';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { and, attachments, branches, desc, eq, inArray } from '@erp/database';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  DRIZZLE_DB,
  type ErpDatabase,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import { assertBranchAccess } from '../../../common/guards/scope.guard';
import { AuditService } from '../audit/audit.service';
import {
  STORAGE_PROVIDER,
  type StorageProvider,
} from './storage-provider.interface';

export interface UploadedAttachmentFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

const ALLOWED_MIME_TYPES = new Set<string>([
  'application/pdf',
  'text/plain',
  'text/csv',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

function sanitizeFileName(rawName: string): string {
  const base = path.posix.basename(rawName.replace(/\\/g, '/'));
  const cleaned = base
    .replace(/\.\./g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^_+/, '');
  return cleaned.length > 0 ? cleaned.slice(0, 200) : 'attachment.bin';
}

@Injectable()
export class AttachmentsService {
  private readonly maxBytes: number;

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    private readonly auditService: AuditService,
  ) {
    const envMax = Number(process.env.MAX_ATTACHMENT_BYTES);
    this.maxBytes =
      Number.isFinite(envMax) && envMax > 0 ? envMax : DEFAULT_MAX_BYTES;
  }

  async upload(
    ctx: RequestContextData,
    file: UploadedAttachmentFile | undefined,
    meta: { entityType: string; entityId: string; branchId?: string | null },
  ) {
    if (!file || !file.buffer || file.size <= 0) {
      throw new BadRequestException('Uploaded file is missing or empty');
    }

    if (file.size > this.maxBytes) {
      throw new BadRequestException(
        `Uploaded file exceeds maximum allowed size (${this.maxBytes} bytes)`,
      );
    }

    const mimeType = file.mimetype.toLowerCase().split(';')[0]?.trim() ?? '';
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      throw new UnsupportedMediaTypeException(
        `Unsupported or disallowed MIME type '${file.mimetype}'`,
      );
    }

    const safeFileName = sanitizeFileName(file.originalname);
    const storageKey = `${ctx.companyId}/${meta.entityType.replace(/[^a-zA-Z0-9_-]/g, '_')}/${meta.entityId}/${crypto.randomUUID()}-${safeFileName}`;
    const branchId = meta.branchId ?? ctx.activeBranchId ?? null;
    assertBranchAccess(ctx, branchId);

    if (branchId !== null) {
      const [branch] = await this.db
        .select({ id: branches.id })
        .from(branches)
        .where(
          and(
            eq(branches.id, branchId),
            eq(branches.companyId, ctx.companyId),
          ),
        )
        .limit(1);
      if (!branch) {
        throw new BadRequestException(
          'Branch does not exist or does not belong to active company',
        );
      }
    }

    await this.storage.putObject(storageKey, file.buffer, mimeType);

    try {
      return await withTransaction(this.db, async (tx) => {
        const [inserted] = await tx
          .insert(attachments)
          .values({
            companyId: ctx.companyId,
            branchId,
            entityType: meta.entityType,
            entityId: meta.entityId,
            fileName: safeFileName,
            mimeType,
            sizeBytes: file.size,
            storageDriver: this.storage.driver,
            storageKey,
            uploadedByUserId: ctx.userId,
          })
          .returning();

        if (!inserted) {
          throw new Error('Failed to persist attachment metadata');
        }

        await this.auditService.log(tx, {
          companyId: ctx.companyId,
          branchId,
          actorUserId: ctx.userId,
          entityType: 'attachment',
          entityId: inserted.id,
          action: 'UPLOAD',
          afterData: {
            entityType: meta.entityType,
            entityId: meta.entityId,
            fileName: safeFileName,
            mimeType,
            sizeBytes: file.size,
          },
          correlationId: ctx.correlationId,
          ipAddress: ctx.ipAddress ?? null,
        });

        return inserted;
      });
    } catch (err) {
      await this.storage.deleteObject(storageKey).catch(() => undefined);
      throw err;
    }
  }

  async list(
    ctx: RequestContextData,
    filter: { entityType?: string; entityId?: string },
  ) {
    const conditions: NonNullable<Parameters<typeof and>[number]>[] = [
      eq(attachments.companyId, ctx.companyId),
    ];
    if (filter.entityType) {
      conditions.push(eq(attachments.entityType, filter.entityType));
    }
    if (filter.entityId) {
      conditions.push(eq(attachments.entityId, filter.entityId));
    }
    if (ctx.effectiveScope === 'OWN') {
      conditions.push(eq(attachments.uploadedByUserId, ctx.userId));
    }
    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      const allowed =
        ctx.allowedBranchIds ?? (ctx.activeBranchId ? [ctx.activeBranchId] : []);
      if (allowed.length === 0) {
        return [];
      }
      conditions.push(inArray(attachments.branchId, allowed));
    }

    return this.db
      .select()
      .from(attachments)
      .where(and(...conditions))
      .orderBy(desc(attachments.createdAt));
  }

  async download(
    ctx: RequestContextData,
    id: string,
  ): Promise<{
    record: typeof attachments.$inferSelect;
    stream: Readable;
  }> {
    const [record] = await this.db
      .select()
      .from(attachments)
      .where(and(eq(attachments.id, id), eq(attachments.companyId, ctx.companyId)))
      .limit(1);

    if (!record) {
      throw new NotFoundException('Attachment not found');
    }

    if (
      ctx.effectiveScope === 'BRANCH' ||
      ctx.effectiveScope === 'OWN'
    ) {
      assertBranchAccess(ctx, record.branchId);
    }
    if (
      ctx.effectiveScope === 'OWN' &&
      record.uploadedByUserId !== ctx.userId
    ) {
      throw new ForbiddenException(
        'Access denied: attachment belongs to another user',
      );
    }

    const stream = await this.storage.getObjectStream(record.storageKey);
    return { record, stream };
  }

  async remove(ctx: RequestContextData, id: string): Promise<{ deleted: true }> {
    const [record] = await this.db
      .select()
      .from(attachments)
      .where(and(eq(attachments.id, id), eq(attachments.companyId, ctx.companyId)))
      .limit(1);

    if (!record) {
      throw new NotFoundException('Attachment not found');
    }

    if (
      ctx.effectiveScope === 'BRANCH' ||
      ctx.effectiveScope === 'OWN'
    ) {
      assertBranchAccess(ctx, record.branchId);
    }
    if (
      ctx.effectiveScope === 'OWN' &&
      record.uploadedByUserId !== ctx.userId
    ) {
      throw new ForbiddenException(
        'Access denied: attachment belongs to another user',
      );
    }

    await withTransaction(this.db, async (tx) => {
      await tx.delete(attachments).where(eq(attachments.id, record.id));
      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: record.branchId,
        actorUserId: ctx.userId,
        entityType: 'attachment',
        entityId: record.id,
        action: 'DELETE',
        beforeData: {
          fileName: record.fileName,
          storageKey: record.storageKey,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });
    });

    await this.storage.deleteObject(record.storageKey).catch(() => undefined);
    return { deleted: true };
  }
}
