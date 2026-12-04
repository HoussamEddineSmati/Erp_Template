import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  CORE_PERMISSIONS,
  DOCUMENT_STATUSES,
  localeSchema,
  MAX_DOCUMENT_LINES,
  uuidSchema,
} from '@erp/shared';
import { z } from 'zod';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { PrintingService } from './printing.service';

const printLineSchema = z.object({
  lineNo: z.number().int().min(1),
  description: z.string().min(1).max(500),
  qty: z.string().min(1),
  unitPrice: z.string().min(1),
  discountAmount: z.string().default('0.0000'),
  taxAmount: z.string().default('0.0000'),
  lineTotal: z.string().min(1),
});

const zatcaFieldMaxBytes = (maxBytes = 255) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((val) => Buffer.byteLength(val, 'utf8') <= maxBytes, {
      message: `Must not exceed ${maxBytes} UTF-8 bytes for ZATCA TLV encoding`,
    });

const printPreviewSchema = z.object({
  locale: localeSchema.default('en'),
  docType: z.string().trim().min(1).max(64).default('SALES_INVOICE'),
  docNumber: z.string().trim().min(1).max(64),
  sellerName: zatcaFieldMaxBytes(255),
  sellerNameAr: z.string().trim().max(200).optional(),
  vatNumber: zatcaFieldMaxBytes(255),
  commercialRegNo: z.string().trim().max(64).optional(),
  branchName: z.string().trim().max(200).optional(),
  buyerName: z.string().trim().max(200).optional(),
  buyerVatNumber: z.string().trim().max(64).optional(),
  timestampIso: zatcaFieldMaxBytes(255),
  issueDate: z.string().trim().max(32).optional(),
  dueDate: z.string().trim().max(32).optional(),
  currencyCode: z.string().trim().length(3).default('SAR'),
  subtotal: z.string().optional(),
  discountTotal: z.string().optional(),
  vatTotal: zatcaFieldMaxBytes(255),
  totalWithVat: zatcaFieldMaxBytes(255),
  status: z.enum(DOCUMENT_STATUSES).optional(),
  notes: z.string().max(2000).optional(),
  lines: z.array(printLineSchema).max(MAX_DOCUMENT_LINES).optional(),
});

const printSalesQuerySchema = z.object({
  locale: localeSchema.default('en'),
});

@ApiTags('printing')
@ApiBearerAuth()
@Controller('printing')
export class PrintingController {
  constructor(private readonly printingService: PrintingService) {}

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @Header('Content-Type', 'text/html; charset=utf-8')
  @RequirePermissions(CORE_PERMISSIONS.printing.render)
  async preview(
    @Body(new ZodValidationPipe(printPreviewSchema))
    body: z.infer<typeof printPreviewSchema>,
  ): Promise<string> {
    const rendered = await this.printingService.renderDocumentHtml(body);
    return rendered.html;
  }

  @Get('sales-invoices/:id')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @RequirePermissions(CORE_PERMISSIONS.printing.render)
  async renderSalesInvoice(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Query(new ZodValidationPipe(printSalesQuerySchema))
    query: { locale: 'en' | 'ar' },
  ): Promise<string> {
    const rendered = await this.printingService.renderSalesDocumentHtml(
      ctx,
      id,
      query.locale,
    );
    return rendered.html;
  }
}
