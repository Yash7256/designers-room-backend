import { HttpException, HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { PaletteEngineError, configFailureDiagnostic, toPaletteFailureDiagnostic } from '@dr/color-engine';
import { AllExceptionsFilter } from './http-exception.filter.js';

function harness() {
  const response = { headersSent: false, status: vi.fn(), json: vi.fn() };
  response.status.mockReturnValue(response);
  const host = { switchToHttp: () => ({ getResponse: () => response }) };
  const filter = new AllExceptionsFilter({ get: () => 'development' } as unknown as ConfigService);
  return { response, host, filter };
}

describe('AllExceptionsFilter palette classifications', () => {
  it('returns 400 with a safe structured diagnostic for invalid configuration', () => {
    const { response, host, filter } = harness();
    filter.catch(new PaletteEngineError(configFailureDiagnostic(['baseColors.primary must be a hex color'], 2)), host as never);
    expect(response.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      statusCode: 400,
      diagnostic: expect.objectContaining({ code: 'PALETTE_INVALID_INPUT', engineVersion: 2 }),
    }));
  });

  it('returns 500 and hides an unexpected engine cause', () => {
    const { response, host, filter } = harness();
    const secretCause = new Error('internal path C:\\private\\engine.ts and DB_PASSWORD=secret');
    const diagnostic = toPaletteFailureDiagnostic(secretCause, { stage: 'candidate-generation', engineVersion: 2 });
    filter.catch(new PaletteEngineError(diagnostic, secretCause), host as never);
    expect(response.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    const body = response.json.mock.calls[0]![0];
    expect(body).toMatchObject({ statusCode: 500, diagnostic: { code: 'PALETTE_UNEXPECTED_FAILURE' } });
    expect(JSON.stringify(body)).not.toContain('private');
    expect(JSON.stringify(body)).not.toContain('DB_PASSWORD');
  });

  it('keeps structured diagnostics when export service raises a 500 HttpException', () => {
    const { response, host, filter } = harness();
    filter.catch(new HttpException({ diagnostic: toPaletteFailureDiagnostic(new Error('secret'), { stage: 'export', engineVersion: 2 }) }, 500), host as never);
    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      statusCode: 500,
      diagnostic: expect.objectContaining({ code: 'PALETTE_UNEXPECTED_FAILURE' }),
    }));
  });

  it.each([
    [HttpStatus.UNAUTHORIZED, 'Unauthorized'],
    [HttpStatus.FORBIDDEN, 'Forbidden'],
    [HttpStatus.NOT_FOUND, 'Not found'],
  ])('preserves the native HTTP %s classification', (status, message) => {
    const { response, host, filter } = harness();
    filter.catch(new HttpException(message, status), host as never);
    expect(response.status).toHaveBeenCalledWith(status);
    expect(response.json).toHaveBeenCalledWith({ statusCode: status, message });
  });
});
