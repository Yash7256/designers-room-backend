import { HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../auth/audit.service.js';
import { generatePalette } from '../color-engine/color-engine.js';
import { parseConfig } from '../color-engine/config.js';
import { exportDesignSystem, exportFilename } from '../color-engine/exporters.js';
import type { ExportFormat, ExportResult } from '../color-engine/types.js';
import { requestContext } from '../common/http/request-context.js';
import type { Request } from 'express';
import { DesignSystemsRepository } from '../design-systems/design-systems.repository.js';

export interface ExportResponse extends ExportResult {
  filename: string;
}

function startOfUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

@Injectable()
export class ExportsService {
  constructor(
    private readonly repository: DesignSystemsRepository,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  async export(
    id: string,
    userId: string,
    format: ExportFormat,
    request: Request,
  ): Promise<ExportResponse> {
    const record = await this.repository.findOwned(id, userId);
    if (!record) throw new NotFoundException('Design system not found');

    const quota = this.config.get<number>('EXPORT_DAILY_QUOTA', 50);
    const used = await this.repository.countExportsSince(userId, startOfUtcDay());
    if (used >= quota) {
      throw new HttpException(
        `Daily export quota of ${quota} reached`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const config = parseConfig(record.config);
    const result = exportDesignSystem(config, generatePalette(config), format);
    await this.repository.recordExport(userId, id, format);

    const context = requestContext(request);
    this.audit.log({
      action: 'DESIGN_SYSTEM_EXPORTED',
      userId,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { id, format },
    });

    return { ...result, filename: exportFilename(record.name, format) };
  }
}
