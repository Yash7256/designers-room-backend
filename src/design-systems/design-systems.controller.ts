import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from '../auth/decorators/public.decorator.js';
import { requestContext } from '../common/http/request-context.js';
import { CreateDesignSystemDto } from './dto/create-design-system.dto.js';
import { CreateReviewCommentDto } from './dto/create-review-comment.dto.js';
import { CreateVersionDto } from './dto/create-version.dto.js';
import { DesignSystemDto } from './dto/design-system.dto.js';
import { ForkDesignSystemDto } from './dto/fork-design-system.dto.js';
import { ListDesignSystemsQueryDto } from './dto/list-design-systems.query.dto.js';
import { UpdateDesignSystemDto } from './dto/update-design-system.dto.js';
import { UpdateVersionReviewDto } from './dto/update-version-review.dto.js';
import { DesignSystemsService } from './design-systems.service.js';

type AuthedRequest = Request & { user: { userId: string } };

@ApiTags('design-systems')
@ApiBearerAuth()
@Controller('design-systems')
export class DesignSystemsController {
  constructor(private readonly service: DesignSystemsService) {}

  @Post()
  async create(@Req() request: AuthedRequest, @Body() dto: CreateDesignSystemDto) {
    const record = await this.service.create(request.user.userId, dto, requestContext(request), 'web');
    return DesignSystemDto.from(record, 1);
  }

  @Get()
  list(@Req() request: AuthedRequest, @Query() query: ListDesignSystemsQueryDto) {
    return this.service.list(request.user.userId, query.limit ?? 50, query.cursor);
  }

  @Get(':id/engagement')
  getEngagement(@Req() request: AuthedRequest, @Param('id') id: string) {
    return this.service.getEngagement(id, request.user.userId);
  }

  @Get(':id/versions')
  listVersions(@Req() request: AuthedRequest, @Param('id') id: string) {
    return this.service.listVersions(id, request.user.userId);
  }

  @Post(':id/versions')
  createVersion(@Req() request: AuthedRequest, @Param('id') id: string, @Body() dto: CreateVersionDto) {
    return this.service.createVersion(id, request.user.userId, dto, requestContext(request));
  }

  @Patch(':id/versions/:versionNo/review')
  updateVersionReview(
    @Req() request: AuthedRequest,
    @Param('id') id: string,
    @Param('versionNo', ParseIntPipe) versionNo: number,
    @Body() dto: UpdateVersionReviewDto,
  ) {
    return this.service.updateVersionReviewStatus(id, versionNo, request.user.userId, dto, requestContext(request));
  }

  @Get(':id/versions/:versionNo/comments')
  listReviewComments(
    @Req() request: AuthedRequest,
    @Param('id') id: string,
    @Param('versionNo', ParseIntPipe) versionNo: number,
  ) {
    return this.service.listReviewComments(id, versionNo, request.user.userId);
  }

  @Post(':id/versions/:versionNo/comments')
  createReviewComment(
    @Req() request: AuthedRequest,
    @Param('id') id: string,
    @Param('versionNo', ParseIntPipe) versionNo: number,
    @Body() dto: CreateReviewCommentDto,
  ) {
    return this.service.addReviewComment(id, versionNo, request.user.userId, dto, requestContext(request));
  }

  @Post(':id/like')
  toggleLike(@Req() request: AuthedRequest, @Param('id') id: string) {
    return this.service.toggleLike(id, request.user.userId);
  }

  @Post(':id/view')
  @Public()
  recordView(@Param('id') id: string) {
    return this.service.recordView(id);
  }

  @Get(':id/meta')
  @Header('Cache-Control', 'no-store')
  getMeta(@Req() request: AuthedRequest, @Param('id') id: string) {
    return this.service.getMeta(id, request.user.userId);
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
    const result = await this.service.update(id, request.user.userId, dto, requestContext(request), 'web');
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
