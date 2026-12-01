import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ExportQueryDto } from './dto/export-query.dto.js';
import { ExportsService } from './exports.service.js';

type AuthedRequest = Request & { user: { userId: string } };

@ApiTags('exports')
@ApiBearerAuth()
@Controller('design-systems')
export class ExportsController {
  constructor(private readonly service: ExportsService) {}

  @Get(':id/export')
  async export(
    @Req() request: AuthedRequest,
    @Param('id') id: string,
    @Query() query: ExportQueryDto,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.service.export(id, request.user.userId, query.format, request);
    const binary = query.format === 'png' || query.format === 'pdf';
    if (!binary && !query.download) {
      response.json({
        format: result.format,
        filename: result.filename,
        content: result.body.toString(),
      });
      return;
    }
    response.setHeader('Content-Type', result.contentType);
    response.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.send(result.body);
  }
}
