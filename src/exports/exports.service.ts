import { HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaletteEngineError, toPaletteFailureDiagnostic } from '@dr/color-engine';
import { AuditService } from '../auth/audit.service.js';
import { generatePaletteShared, parseConfigShared } from '../color-engine/engine-bridge.js';
import { paletteDiagnosticHttpStatus, safePaletteDiagnostic } from '../color-engine/safe-diagnostic.js';
import { exportDesignSystem, exportFilename } from '../color-engine/exporters.js';
import type { CanonicalExportFormat, ExportFormat, ExportRequestFormat, ExportResult } from '../color-engine/types.js';
import { requestContext } from '../common/http/request-context.js';
import type { Request } from 'express';
import { DesignSystemsRepository } from '../design-systems/design-systems.repository.js';

export interface ExportResponse extends ExportResult {
  filename: string;
  format: CanonicalExportFormat;
}

function internalFormat(format: ExportRequestFormat): ExportFormat {
  switch (format) {
    case 'css':
      return 'css-variables';
    case 'tailwind':
      return 'tailwind-v4';
    case 'json':
    case 'dtcg':
      return 'design-tokens';
    default:
      return format;
  }
}

function canonicalFormat(format: ExportFormat): CanonicalExportFormat {
  switch (format) {
    case 'css-variables':
      return 'css';
    case 'tailwind-v3':
    case 'tailwind-v4':
      return 'tailwind-v4';
    case 'design-tokens':
      return 'dtcg';
    default:
      return format;
  }
}

function startOfUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

@Injectable()
export class ExportsService {
  private readonly logger = new Logger(ExportsService.name);
  constructor(
    private readonly repository: DesignSystemsRepository,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  async export(
    id: string,
    userId: string,
    format: ExportRequestFormat,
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

    const resolvedFormat = internalFormat(format);
    let result: ExportResult;
    try {
      const config = parseConfigShared(record.config);
      result = exportDesignSystem(config, generatePaletteShared(config), resolvedFormat);
    } catch (error) {
      const rawDiagnostic = error instanceof PaletteEngineError
        ? error.diagnostic
        : toPaletteFailureDiagnostic(error, { stage: 'export', category: 'export-failure' });
      const diagnostic = safePaletteDiagnostic(rawDiagnostic);
      const status = paletteDiagnosticHttpStatus(diagnostic);
      if (status === HttpStatus.INTERNAL_SERVER_ERROR) this.logger.error(`Palette export failed (${diagnostic.code})`, error instanceof Error ? (error.cause instanceof Error ? error.cause.stack : error.stack) : undefined);
      else this.logger.warn(`Palette export rejected (${diagnostic.code})`);
      throw new HttpException({ diagnostic }, status);
    }
    const responseFormat = canonicalFormat(resolvedFormat);
    await this.repository.recordExport(userId, id, responseFormat);

    const context = requestContext(request);
    this.audit.log({
      action: 'DESIGN_SYSTEM_EXPORTED',
      userId,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { id, format: responseFormat },
    });

    return { ...result, filename: exportFilename(record.name, resolvedFormat), format: responseFormat };
  }
}
