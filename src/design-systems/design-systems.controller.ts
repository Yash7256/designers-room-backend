import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { requestContext } from '../common/http/request-context.js';
import { CreateDesignSystemDto } from './dto/create-design-system.dto.js';
import { DesignSystemDto } from './dto/design-system.dto.js';
import { ForkDesignSystemDto } from './dto/fork-design-system.dto.js';
import { ListDesignSystemsQueryDto } from './dto/list-design-systems.query.dto.js';
import { UpdateDesignSystemDto } from './dto/update-design-system.dto.js';
import { DesignSystemsService } from './design-systems.service.js';

type AuthedRequest = Request & { user: { userId: string } };

@ApiTags('design-systems')
@ApiBearerAuth()
@Controller('design-systems')
export class DesignSystemsController {
  constructor(private readonly service: DesignSystemsService) {}

  @Post()
  async create(@Req() request: AuthedRequest, @Body() dto: CreateDesignSystemDto) {
    const record = await this.service.create(request.user.userId, dto, requestContext(request));
    return DesignSystemDto.from(record, 1);
  }

  @Get()
  list(@Req() request: AuthedRequest, @Query() query: ListDesignSystemsQueryDto) {
    return this.service.list(request.user.userId, query.limit ?? 50, query.cursor);
  }

  @Get(':id')
  async get(@Req() request: AuthedRequest, @Param('id') id: string) {
    const record = await this.service.getOwned(id, request.user.userId);
    return DesignSystemDto.from(record);
  }

  @Patch(':id')
  async update(
    @Req() request: AuthedRequest,
    @Param('id') id: string,
    @Body() dto: UpdateDesignSystemDto,
  ) {
    const result = await this.service.update(id, request.user.userId, dto, requestContext(request));
    return DesignSystemDto.from(result.record, result.latestVersionNo);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Req() request: AuthedRequest, @Param('id') id: string): Promise<void> {
    await this.service.remove(id, request.user.userId, requestContext(request));
  }

  @Post(':id/fork')
  async fork(
    @Req() request: AuthedRequest,
    @Param('id') id: string,
    @Body() dto: ForkDesignSystemDto,
  ) {
    const record = await this.service.fork(id, request.user.userId, dto, requestContext(request));
    return DesignSystemDto.from(record, 1);
  }
}
