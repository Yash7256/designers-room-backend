import { Body, Controller, Get, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { UserProfileDto } from './dto/user-profile.dto.js';
import type { UserProfile } from './users.repository.js';
import { UsersService } from './users.service.js';

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  getProfile(@Req() request: Request & { user: { profile: UserProfile } }) {
    return UserProfileDto.from(request.user.profile);
  }

  @Patch('me')
  async updateProfile(
    @Req() request: Request & { user: { userId: string } },
    @Body() dto: UpdateProfileDto,
  ) {
    const profile = await this.usersService.updateProfile(request.user.userId, dto);
    return UserProfileDto.from(profile);
  }

  @Get(':id/follow-status')
  getFollowStatus(
    @Req() request: Request & { user: { userId: string } },
    @Param('id') id: string,
  ) {
    return this.usersService.getFollowStatus(request.user.userId, id);
  }

  @Post(':id/follow')
  toggleFollow(
    @Req() request: Request & { user: { userId: string } },
    @Param('id') id: string,
  ) {
    return this.usersService.toggleFollow(request.user.userId, id);
  }
}
