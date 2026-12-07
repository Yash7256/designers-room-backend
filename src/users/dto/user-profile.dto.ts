import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import type { UserProfile } from '../users.repository.js';

/**
 * Explicit response shape for `/users/me`. Internal columns such as
 * `googleId`, `figmaId`, `adminGoogleId`, and `sessionsRevokedAt` are never
 * serialized.
 */
export class UserProfileDto {
  @ApiProperty()
  @Expose()
  id: string;

  @ApiProperty()
  @Expose()
  email: string;

  @ApiProperty()
  @Expose()
  name: string;

  @ApiProperty({ enum: ['USER', 'ADMIN'] })
  @Expose()
  role: string;

  @ApiProperty()
  @Expose()
  createdAt: Date;

  static from(profile: UserProfile): UserProfileDto {
    const dto = new UserProfileDto();
    dto.id = profile.id;
    dto.email = profile.email;
    dto.name = profile.name;
    dto.role = profile.role;
    dto.createdAt = profile.createdAt;
    return dto;
  }
}
