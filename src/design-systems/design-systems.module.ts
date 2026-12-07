import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { SocialModule } from '../social/social.module.js';
import { DesignSystemsController } from './design-systems.controller.js';
import { DesignSystemsRepository } from './design-systems.repository.js';
import { DesignSystemsService } from './design-systems.service.js';

@Module({
  imports: [AuthModule, DatabaseModule, SocialModule],
  controllers: [DesignSystemsController],
  providers: [DesignSystemsRepository, DesignSystemsService],
  exports: [DesignSystemsRepository, DesignSystemsService],
})
export class DesignSystemsModule {}
