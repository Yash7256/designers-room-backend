import {
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  type ValidationArguments,
} from 'class-validator';
import { validateConfig } from '../../color-engine/config.js';
import type { DesignSystemConfigV1 } from '../../color-engine/types.js';

@ValidatorConstraint({ name: 'isDesignSystemConfig', async: false })
export class IsDesignSystemConfigConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return validateConfig(value).valid;
  }

  defaultMessage(args: ValidationArguments): string {
    const result = validateConfig(args.value);
    return result.valid
      ? 'config is invalid'
      : `config is invalid: ${result.errors.slice(0, 3).join('; ')}`;
  }
}

export function IsDesignSystemConfig(): PropertyDecorator {
  return Validate(IsDesignSystemConfigConstraint);
}

export type ValidDesignSystemConfig = DesignSystemConfigV1;
