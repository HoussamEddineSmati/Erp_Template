import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { CORE_PERMISSIONS, uuidSchema } from '@erp/shared';
import type { Response } from 'express';
import { z } from 'zod';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { getMaxAttachmentBytes } from '../../../common/config/env';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  AttachmentsService,
  type UploadedAttachmentFile,
} from './attachments.service';

const uploadMetadataSchema = z.object({
  entityType: z.string().trim().min(2).max(64),
  entityId: uuidSchema,
  branchId: uuidSchema.optional(),
});

const listAttachmentsQuerySchema = z.object({
  entityType: z.string().trim().min(1).max(64).optional(),
  entityId: uuidSchema.optional(),
});

@ApiTags('attachments')
@ApiBearerAuth()
@Controller('attachments')
export class AttachmentsController {
  constructor(private readonly attachmentsService: AttachmentsService) {}

  @Post()
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      // Multer buffers the upload in memory: cap it at the transport level so an oversized or
      // multi-part flood is rejected (413) before it is fully read.
      limits: { fileSize: getMaxAttachmentBytes(), files: 1, fields: 10 },
    }),
  )
  @RequirePermissions(CORE_PERMISSIONS.attachments.upload)
  async upload(
    @ReqContext() ctx: RequestContextData,
    @UploadedFile() file: UploadedAttachmentFile | undefined,
    @Body(new ZodValidationPipe(uploadMetadataSchema))
    body: { entityType: string; entityId: string; branchId?: string },
  ) {
    const data = await this.attachmentsService.upload(ctx, file, body);
    return { data };
  }

  @Get()
  @RequirePermissions(CORE_PERMISSIONS.attachments.read)
  async list(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listAttachmentsQuerySchema))
    query: { entityType?: string; entityId?: string },
  ) {
    const data = await this.attachmentsService.list(ctx, query);
    return { data };
  }

  @Get(':id/download')
  @RequirePermissions(CORE_PERMISSIONS.attachments.read)
  async download(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const { record, stream } = await this.attachmentsService.download(ctx, id);
    res.setHeader('Content-Type', record.mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${record.fileName.replace(/"/g, '')}"`,
    );
    return new StreamableFile(stream);
  }

  @Delete(':id')
  @RequirePermissions(CORE_PERMISSIONS.attachments.delete)
  async remove(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.attachmentsService.remove(ctx, id);
    return { data };
  }
}
