import { HttpException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../auth/audit.service.js';
import type { DesignSystemConfigV1 } from '../color-engine/types.js';
import type { DesignSystemsRepository } from '../design-systems/design-systems.repository.js';
import type { DesignSystemRecord } from '../design-systems/dto/design-system.dto.js';
import { generatePaletteShared } from '../color-engine/engine-bridge.js';
import { ExportsService } from './exports.service.js';
import * as exporters from '../color-engine/exporters.js';

const config: DesignSystemConfigV1 = {
  schemaVersion: 1,
  baseColors: { primary: '#f97316', secondary: null, accent: null },
  harmonyMode: 'analogous',
  overrides: {},
  locks: [],
  themeModes: { light: true, dark: true },
  neutralTint: 'warm',
};

function record(systemConfig: DesignSystemConfigV1 = config): DesignSystemRecord {
  return {
    id: 'system-1',
    userId: 'user-1',
    name: 'My System',
    config: systemConfig,
    visibility: 'PRIVATE',
    slug: 'short-slug',
    forkedFromId: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    revision: 1,
    lastEditedBy: 'web',
  };
}

describe('ExportsService', () => {
  const repository = {
    findOwned: vi.fn(async () => record()),
    countExportsSince: vi.fn(async () => 0),
    recordExport: vi.fn(async () => undefined),
  };
  const audit = { log: vi.fn() };
  const configService = { get: vi.fn(() => 50) };
  const request = {
    ip: '203.0.113.7',
    get: (name: string) => (name === 'user-agent' ? 'vitest' : undefined),
  } as unknown as Request;
  let service: ExportsService;

  beforeEach(() => {
    vi.clearAllMocks();
    repository.findOwned.mockResolvedValue(record());
    repository.countExportsSince.mockResolvedValue(0);
    service = new ExportsService(
      repository as unknown as DesignSystemsRepository,
      audit as unknown as AuditService,
      configService as unknown as ConfigService,
    );
  });

  it('generates the requested export and records it', async () => {
    const result = await service.export('system-1', 'user-1', 'css', request);

    expect(result.body).toContain(':root {');
    expect(result.filename).toBe('My-System.css');
    expect(result.format).toBe('css');
    expect(repository.recordExport).toHaveBeenCalledWith('user-1', 'system-1', 'css');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'DESIGN_SYSTEM_EXPORTED' }),
    );
  });

  it('exports the canonical generated role colors for every harmony mode', async () => {
    const modes = ['analogous', 'complementary', 'triadic', 'split-complementary', 'tetradic', 'monochrome'] as const;
    const secondary500 = new Set<string>();

    for (const harmonyMode of modes) {
      const modeConfig = { ...config, engineVersion: 2 as const, harmonyMode };
      repository.findOwned.mockResolvedValueOnce(record(modeConfig));

      const result = await service.export('system-1', 'user-1', 'css', request);
      const canonical = generatePaletteShared(modeConfig);
      secondary500.add(canonical.roles.secondary[500]);
      expect(result.body).toContain(canonical.roles.secondary[500]);
      expect(result.body).toContain(canonical.roles.accent[500]);
    }

    expect(secondary500.size).toBeGreaterThan(1);
  });

  it('enforces the daily quota before generating a file', async () => {
    repository.countExportsSince.mockResolvedValueOnce(50);
    const error = await service.export('system-1', 'user-1', 'png', request).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
    expect(repository.recordExport).not.toHaveBeenCalled();
  });

  it('does not leak other users systems', async () => {
    repository.findOwned.mockResolvedValueOnce(null);
    await expect(service.export('system-1', 'user-1', 'pdf', request)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('returns a safe structured diagnostic for invalid palette export input', async () => {
    repository.findOwned.mockResolvedValueOnce(record({ ...config, baseColors: { ...config.baseColors, primary: 'not-a-color' } } as never));
    const error = await service.export('system-1', 'user-1', 'css', request).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(400);
    expect((error as HttpException).getResponse()).toMatchObject({ diagnostic: {
      code: 'PALETTE_INVALID_INPUT', category: 'invalid-input', stage: 'input-validation',
      suggestedAction: expect.any(String),
    } });
    expect(JSON.stringify((error as HttpException).getResponse())).not.toContain('not-a-color');
  });

  it('classifies an unexpected serializer failure as HTTP 500 and hides its cause', async () => {
    const serializer = vi.spyOn(exporters, 'exportDesignSystem').mockImplementationOnce(() => {
      throw new Error('private serializer path /srv/internal.ts');
    });
    const error = await service.export('system-1', 'user-1', 'css', request).catch((cause: unknown) => cause);
    serializer.mockRestore();
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(500);
    const response = (error as HttpException).getResponse();
    expect(response).toMatchObject({ diagnostic: { code: 'PALETTE_UNEXPECTED_FAILURE', category: 'export-failure' } });
    expect(JSON.stringify(response)).not.toContain('/srv/internal.ts');
  });
});
