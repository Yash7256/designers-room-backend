import { Module } from '@nestjs/common';
import { DesignSystemsModule } from '../design-systems/design-systems.module.js';
import { ShareController } from './share.controller.js';
import { ShareService } from './share.service.js';

@Module({
  imports: [DesignSystemsModule],
  controllers: [ShareController],
  providers: [ShareService],
})
export class ShareModule {}
