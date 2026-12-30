import { Inject, Injectable } from '@nestjs/common';
import type {
  ConsentStatus,
  ContactMethod,
  HouseholdRole,
  Person,
  PersonRelationship,
  Prisma,
} from '@prisma/client';
import { personDisplayName } from '@ward-comms/domain';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface PersonSearchOptions {
  query?: string;
  includeInactive?: boolean;
  householdId?: string;
  limit?: number;
  offset?: number;
}

export type PersonWithHouseholds = Person & {
  householdMemberships: { household: { name: string }; endedAt: Date | null }[];
};

export type PersonDetail = Person & {
  contactMethods: (ContactMethod & {
    consent: {
      status: ConsentStatus;
      source: string | null;
      grantedAt: Date | null;
      revokedAt: Date | null;
    } | null;
  })[];
  householdMemberships: {
    id: string;
    householdId: string;
    household: { name: string };
    householdRole: HouseholdRole;
    startedAt: Date;
    endedAt: Date | null;
  }[];
  relationshipsFrom: (PersonRelationship & {
    relatedPerson: { firstName: string; lastName: string; preferredName: string | null };
  })[];
};

export interface CreatePersonInput {
  wardId: string;
  firstName: string;
  lastName: string;
  preferredName?: string | null;
  gender?: 'Male' | 'Female' | 'NotSpecified';
  dateOfBirth?: Date | null;
}

export interface UpdatePersonInput {
  firstName?: string;
  lastName?: string;
  preferredName?: string | null;
  gender?: 'Male' | 'Female' | 'NotSpecified';
  dateOfBirth?: Date | null;
}

/**
 * Prisma-backed repository for Person. Contains no authorization or
 * minor-redaction decisions — those live in DirectoryService and
 * packages/domain — only data access, always scoped by `wardId` so one
 * ward's directory data can never leak into another's queries.
 */
@Injectable()
export class PersonRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** One page of matching people, and how many match in all. */
  async search(
    wardId: string,
    options: PersonSearchOptions,
  ): Promise<{ people: PersonWithHouseholds[]; total: number }> {
    // Each word may match either name, so "Ada Bramblewick" finds her.
    const words = options.query?.trim().split(/\s+/).filter(Boolean) ?? [];
    const where: Prisma.PersonWhereInput = {
      wardId,
      archivedAt: options.includeInactive ? undefined : null,
      AND: words.map((word) => ({
        OR: [
          { firstName: { contains: word, mode: 'insensitive' } },
          { lastName: { contains: word, mode: 'insensitive' } },
          { preferredName: { contains: word, mode: 'insensitive' } },
        ],
      })),
      ...(options.householdId
        ? { householdMemberships: { some: { householdId: options.householdId, endedAt: null } } }
        : {}),
    };
    const [people, total] = await Promise.all([
      this.prisma.client.person.findMany({
        where,
        include: {
          householdMemberships: {
            where: { endedAt: null },
            include: { household: { select: { name: true } } },
          },
        },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
        skip: options.offset ?? 0,
        take: options.limit ?? 50,
      }),
      this.prisma.client.person.count({ where }),
    ]);
    return { people, total };
  }

  async findByIdForWard(wardId: string, personId: string): Promise<PersonDetail | null> {
    return this.prisma.client.person.findFirst({
      where: { id: personId, wardId },
      include: {
        contactMethods: { include: { consent: true }, orderBy: { createdAt: 'asc' } },
        householdMemberships: {
          include: { household: { select: { name: true } } },
          orderBy: { startedAt: 'desc' },
        },
        relationshipsFrom: {
          where: { archivedAt: null },
          include: {
            relatedPerson: { select: { firstName: true, lastName: true, preferredName: true } },
          },
        },
      },
    });
  }

  async listDisplayNamesForWard(wardId: string, personIds: string[]): Promise<Map<string, string>> {
    const uniqueIds = [...new Set(personIds)];
    if (uniqueIds.length === 0) {
      return new Map();
    }

    const rows = await this.prisma.client.person.findMany({
      where: { wardId, id: { in: uniqueIds } },
      select: { id: true, firstName: true, lastName: true, preferredName: true },
    });

    return new Map(rows.map((person) => [person.id, personDisplayName(person)]));
  }

  async create(input: CreatePersonInput): Promise<Person> {
    return this.prisma.client.person.create({
      data: {
        wardId: input.wardId,
        firstName: input.firstName,
        lastName: input.lastName,
        preferredName: input.preferredName ?? null,
        gender: input.gender ?? 'NotSpecified',
        dateOfBirth: input.dateOfBirth ?? null,
      },
    });
  }

  async update(personId: string, input: UpdatePersonInput): Promise<Person> {
    return this.prisma.client.person.update({
      where: { id: personId },
      data: input,
    });
  }

  async archive(personId: string): Promise<void> {
    await this.prisma.client.person.update({
      where: { id: personId },
      data: { archivedAt: new Date() },
    });
  }

  async restore(personId: string): Promise<void> {
    await this.prisma.client.person.update({
      where: { id: personId },
      data: { archivedAt: null },
    });
  }

  /** Active ward people with household roles for audience rule evaluation. */
  async listActiveForRuleEvaluation(wardId: string): Promise<
    {
      id: string;
      firstName: string;
      lastName: string;
      preferredName: string | null;
      gender: 'Male' | 'Female' | 'NotSpecified';
      dateOfBirth: Date | null;
      archivedAt: Date | null;
      householdMemberships: { householdRole: 'Head' | 'Member'; endedAt: Date | null }[];
    }[]
  > {
    return this.prisma.client.person.findMany({
      where: { wardId, archivedAt: null },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        preferredName: true,
        gender: true,
        dateOfBirth: true,
        archivedAt: true,
        householdMemberships: {
          where: { endedAt: null },
          select: { householdRole: true, endedAt: true },
        },
      },
    });
  }
}
