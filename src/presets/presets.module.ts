import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { PresetsController } from './presets.controller.js';
import { PresetsRepository } from './presets.repository.js';
import { PresetsService } from './presets.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [PresetsController],
  providers: [PresetsRepository, PresetsService],
  exports: [PresetsRepository],
})
export class PresetsModule {}
