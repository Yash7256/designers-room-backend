import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { SocialRepository } from './social.repository.js';

@Module({
  imports: [DatabaseModule],
  providers: [SocialRepository],
  exports: [SocialRepository],
})
export class SocialModule {}
