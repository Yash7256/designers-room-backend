import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { PresetRecord } from './dto/preset.dto.js';

@Injectable()
export class PresetsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(): Promise<PresetRecord[]> {
    const rows = await this.prisma.client.preset.findMany({
      orderBy: [{ createdAt: 'asc' }, { name: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      config: row.config,
      tags: row.tags,
      createdAt: row.createdAt,
    }));
  }
}
