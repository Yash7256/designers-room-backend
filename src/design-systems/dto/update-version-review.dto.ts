import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export const DESIGN_SYSTEM_REVIEW_STATUSES = ['DRAFT', 'IN_REVIEW', 'APPROVED', 'CHANGES_REQUESTED'] as const;
export type DesignSystemReviewStatus = (typeof DESIGN_SYSTEM_REVIEW_STATUSES)[number];

export class UpdateVersionReviewDto {
  @ApiProperty({ enum: DESIGN_SYSTEM_REVIEW_STATUSES })
  @IsIn(DESIGN_SYSTEM_REVIEW_STATUSES)
  status!: DesignSystemReviewStatus;
}
