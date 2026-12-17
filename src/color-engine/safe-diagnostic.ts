import type { PaletteFailureDiagnostic } from '@dr/color-engine';

const safeText: Record<string, { message: string; action: string }> = {
  PALETTE_INVALID_INPUT: { message: 'The palette request contains invalid input.', action: 'Correct the highlighted input and try again.' },
  PALETTE_UNSUPPORTED_CONFIGURATION: { message: 'The palette configuration is unsupported.', action: 'Check the configuration version and supported options.' },
  PALETTE_UNSUPPORTED_ENGINE_VERSION: { message: 'The requested color engine version is unsupported.', action: 'Select a supported engine version and retry.' },
  PALETTE_CONSTRAINT_UNSATISFIED: { message: 'The palette could not satisfy its hard constraints.', action: 'Review and relax one or more constraints.' },
  PALETTE_CANDIDATES_REJECTED: { message: 'No generated palette option met the hard constraints.', action: 'Review the constraint details and adjust the requirements.' },
  PALETTE_CANDIDATE_GENERATION_FAILED: { message: 'A palette option could not be generated.', action: 'Retry with supported colors and harmony settings.' },
  PALETTE_CANDIDATE_EVALUATION_FAILED: { message: 'A palette option could not be evaluated.', action: 'Review the palette constraints and retry.' },
  PALETTE_RANKING_FAILED: { message: 'Palette options could not be ranked.', action: 'Retry generation.' },
  PALETTE_MATERIALIZATION_FAILED: { message: 'Generated colors could not be saved as overrides.', action: 'Retry generation with the same configuration.' },
  PALETTE_FINAL_VALIDATION_FAILED: { message: 'The final palette did not pass validation.', action: 'Review overrides and hard constraints.' },
  PALETTE_INVALID_OVERRIDE: { message: 'A palette override is invalid.', action: 'Use a supported token path and valid HEX value.' },
  PALETTE_GENERATION_FAILED: { message: 'Palette generation could not be completed.', action: 'Review the configuration and retry.' },
  PALETTE_UNEXPECTED_FAILURE: { message: 'The palette operation could not be completed.', action: 'Retry. If it continues, contact support.' },
  PALETTE_EXPORT_FAILED: { message: 'The palette could not be exported.', action: 'Check the palette values and retry the export.' },
  PALETTE_RESOURCE_LIMIT: { message: 'The palette request exceeded a processing limit.', action: 'Reduce the request size and retry.' },
};

/** Strip any free-form internal/legacy engine text before returning it over an API boundary. */
export function safePaletteDiagnostic(diagnostic: PaletteFailureDiagnostic): PaletteFailureDiagnostic {
  const text = safeText[diagnostic.code] ?? { message: 'The palette operation could not be completed.', action: 'Retry. If it continues, contact support.' };
  return { ...diagnostic, message: text.message, suggestedAction: text.action };
}

/** User-correctable configuration diagnostics are client errors; unclassified failures are server errors. */
export function paletteDiagnosticHttpStatus(diagnostic: PaletteFailureDiagnostic): 400 | 500 {
  switch (diagnostic.code) {
    case 'PALETTE_INVALID_INPUT':
    case 'PALETTE_UNSUPPORTED_CONFIGURATION':
    case 'PALETTE_UNSUPPORTED_ENGINE_VERSION':
    case 'PALETTE_INVALID_OVERRIDE':
    case 'PALETTE_CONSTRAINT_UNSATISFIED':
    case 'PALETTE_CANDIDATES_REJECTED':
      return 400;
    default:
      return 500;
  }
}
