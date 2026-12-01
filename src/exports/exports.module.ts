import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DesignSystemsModule } from '../design-systems/design-systems.module.js';
import { ExportsController } from './exports.controller.js';
import { ExportsService } from './exports.service.js';

@Module({
  imports: [AuthModule, DesignSystemsModule],
  controllers: [ExportsController],
  providers: [ExportsService],
})
export class ExportsModule {}
