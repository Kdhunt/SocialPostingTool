import { Inject, Injectable } from '@nestjs/common';
import type { CampaignSchedule } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';

/** Prisma-backed repository for CampaignSchedule. */
@Injectable()
export class CampaignScheduleRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async listForCampaign(campaignId: string): Promise<CampaignSchedule[]> {
    return this.prisma.client.campaignSchedule.findMany({ where: { campaignId }, orderBy: { createdAt: 'desc' } });
  }

  async create(input: { campaignId: string; scheduledFor: Date; createdByUserId: string }): Promise<CampaignSchedule> {
    return this.prisma.client.campaignSchedule.create({
      data: { campaignId: input.campaignId, scheduledFor: input.scheduledFor, createdByUserId: input.createdByUserId },
    });
  }

  /**
   * Moves a scheduled campaign to another time. The old time stays in the
   * history as cancelled, and both changes happen together so the campaign
   * never has two open times or none.
   */
  async replaceOpenForCampaign(input: { campaignId: string; scheduledFor: Date; createdByUserId: string }): Promise<void> {
    await this.prisma.client.$transaction([
      this.prisma.client.campaignSchedule.updateMany({
        where: { campaignId: input.campaignId, cancelledAt: null },
        data: { cancelledAt: new Date() },
      }),
      this.prisma.client.campaignSchedule.create({ data: input }),
    ]);
  }

  /** Marks the campaign's schedules as cancelled, so its history says they never ran. */
  async cancelOpenForCampaign(campaignId: string, cancelledAt: Date): Promise<void> {
    await this.prisma.client.campaignSchedule.updateMany({
      where: { campaignId, cancelledAt: null },
      data: { cancelledAt },
    });
  }
}
