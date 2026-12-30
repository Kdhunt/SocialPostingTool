import { Inject, Injectable } from '@nestjs/common';
import type { ApplicationUser } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface UserPermissions {
  user: ApplicationUser;
  permissionKeys: string[];
}

export const WARD_ADMIN_ROLE = 'WardAdmin';
export const ONLY_ADMINISTRATOR_MESSAGE =
  'This is the unit’s only administrator, and without one nobody could manage it. Make someone else an administrator first.';

/** Prisma's case-insensitive match treats _ and % as wildcards, so its results are compared again here. */
function sameUsername(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Prisma-backed repository for ApplicationUser. Contains no authorization
 * or authentication *decisions* — those live in AuthService and
 * packages/domain — only data access.
 */
@Injectable()
export class UserRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** The unit a user belongs to, for the signed-in user payload. */
  async findUnitSummary(unitId: string): Promise<{ name: string; level: 'Ward' | 'Stake' | 'Region' | 'District' } | null> {
    return this.prisma.client.ward.findUnique({ where: { id: unitId }, select: { name: true, level: true } });
  }

  /** Looks up an active (not archived) user by username inside one unit. */
  /**
   * Phones capitalize the first letter of what people type, so "Jane.doe"
   * finds jane.doe. An exact match always wins, and when older accounts differ
   * only by capitals nobody is guessed.
   */
  async findActiveByUsernameInUnit(unitId: string, username: string): Promise<ApplicationUser | null> {
    const typed = username.trim();
    const matches = await this.prisma.client.applicationUser.findMany({
      where: {
        username: { equals: typed, mode: 'insensitive' },
        archivedAt: null,
        wardId: unitId,
        ward: { archivedAt: null },
      },
    });
    const candidates = matches.filter((user) => sameUsername(user.username, typed));
    const exact = candidates.find((user) => user.username === typed);
    return exact ?? (candidates.length === 1 ? (candidates[0] ?? null) : null);
  }

  /** True when this is the unit's only administrator who can still sign in. */
  async isOnlyActiveAdministrator(wardId: string, userId: string): Promise<boolean> {
    const administrators = await this.prisma.client.applicationUser.findMany({
      where: { wardId, archivedAt: null, disabledAt: null, roles: { some: { role: { name: WARD_ADMIN_ROLE } } } },
      select: { id: true },
    });
    return administrators.length === 1 && administrators[0]?.id === userId;
  }

  /**
   * Every active PlatformAdmin. There must be at most one; env bootstrap
   * is the only supported way to create that account.
   */
  async findActivePlatformOperators(): Promise<ApplicationUser[]> {
    return this.prisma.client.applicationUser.findMany({
      where: {
        archivedAt: null,
        roles: { some: { role: { name: 'PlatformAdmin' } } },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findById(id: string): Promise<ApplicationUser | null> {
    return this.prisma.client.applicationUser.findUnique({ where: { id } });
  }

  async recordFailedLogin(userId: string, failedLoginAttempts: number, lockedUntil: Date | null): Promise<void> {
    await this.prisma.client.applicationUser.update({
      where: { id: userId },
      data: { failedLoginAttempts, lastFailedLoginAt: new Date(), lockedUntil },
    });
  }

  async recordSuccessfulLogin(userId: string): Promise<void> {
    await this.prisma.client.applicationUser.update({
      where: { id: userId },
      data: { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: new Date() },
    });
  }

  async disable(userId: string): Promise<void> {
    await this.prisma.client.applicationUser.update({
      where: { id: userId },
      data: { disabledAt: new Date() },
    });
  }

  async enable(userId: string): Promise<void> {
    await this.prisma.client.applicationUser.update({
      where: { id: userId },
      data: { disabledAt: null },
    });
  }

  async getPermissionKeys(userId: string): Promise<string[]> {
    const userRoles = await this.prisma.client.userRole.findMany({
      where: { userId },
      include: { role: { include: { rolePermissions: { include: { permission: true } } } } },
    });

    const keys = new Set<string>();
    for (const userRole of userRoles) {
      for (const rolePermission of userRole.role.rolePermissions) {
        keys.add(rolePermission.permission.key);
      }
    }
    return [...keys];
  }

  async listForWard(wardId: string): Promise<
    Array<{
      id: string;
      username: string;
      email: string | null;
      emailVerifiedAt: Date | null;
      displayName: string;
      disabledAt: Date | null;
      lastLoginAt: Date | null;
      roles: Array<{ id: string; name: string }>;
    }>
  > {
    const users = await this.prisma.client.applicationUser.findMany({
      where: { wardId, archivedAt: null },
      orderBy: { username: 'asc' },
      include: { roles: { include: { role: true } } },
    });
    return users.map((user) => ({
      id: user.id,
      username: user.username,
      email: user.email,
      emailVerifiedAt: user.emailVerifiedAt,
      displayName: user.displayName,
      disabledAt: user.disabledAt,
      lastLoginAt: user.lastLoginAt,
      roles: user.roles.map((userRole) => ({ id: userRole.role.id, name: userRole.role.name })),
    }));
  }

  async findByIdForWard(wardId: string, userId: string): Promise<ApplicationUser | null> {
    return this.prisma.client.applicationUser.findFirst({
      where: { id: userId, wardId, archivedAt: null },
    });
  }

  async create(input: {
    wardId: string;
    username: string;
    email: string;
    displayName: string;
    passwordHash: string;
    roleIds: string[];
  }): Promise<ApplicationUser> {
    return this.prisma.client.$transaction(async (tx) => {
      const user = await tx.applicationUser.create({
        data: {
          wardId: input.wardId,
          username: input.username,
          email: input.email,
          displayName: input.displayName,
          passwordHash: input.passwordHash,
          passwordUpdatedAt: new Date(),
        },
      });
      await tx.userRole.createMany({
        data: input.roleIds.map((roleId) => ({ userId: user.id, roleId })),
      });
      return user;
    });
  }

  async assignRoles(userId: string, roleIds: string[]): Promise<void> {
    await this.prisma.client.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId } });
      await tx.userRole.createMany({
        data: roleIds.map((roleId) => ({ userId, roleId })),
      });
    });
  }

  async hasRole(userId: string, roleName: string): Promise<boolean> {
    const row = await this.prisma.client.userRole.findFirst({
      where: { userId, role: { name: roleName } },
    });
    return row !== null;
  }

  async setPasswordHash(userId: string, passwordHash: string): Promise<void> {
    await this.prisma.client.applicationUser.update({
      where: { id: userId },
      data: {
        passwordHash,
        passwordUpdatedAt: new Date(),
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    });
  }

  async isUsernameTaken(wardId: string, username: string): Promise<boolean> {
    const matches = await this.prisma.client.applicationUser.findMany({
      where: { wardId, username: { equals: username, mode: 'insensitive' }, archivedAt: null },
      select: { username: true },
    });
    return matches.some((user) => sameUsername(user.username, username));
  }

  async findActiveByNormalizedEmail(email: string): Promise<ApplicationUser[]> {
    return this.prisma.client.applicationUser.findMany({
      where: { email, archivedAt: null, disabledAt: null },
    });
  }

  async isEmailTaken(wardId: string, email: string, excludeUserId?: string): Promise<boolean> {
    const existing = await this.prisma.client.applicationUser.findFirst({
      where: {
        wardId,
        email,
        archivedAt: null,
        ...(excludeUserId ? { id: { not: excludeUserId } } : {}),
      },
    });
    return existing !== null;
  }

  async updateEmail(userId: string, email: string): Promise<void> {
    await this.prisma.client.applicationUser.update({
      where: { id: userId },
      data: { email, emailVerifiedAt: null },
    });
  }

  async setTotpSecretEncrypted(userId: string, totpSecretEncrypted: string): Promise<void> {
    await this.prisma.client.applicationUser.update({
      where: { id: userId },
      data: {
        totpSecretEncrypted,
        totpEnabledAt: null,
        totpFailedAttempts: 0,
        totpLockedUntil: null,
      },
    });
  }

  async confirmTotpEnabled(userId: string): Promise<void> {
    await this.prisma.client.applicationUser.update({
      where: { id: userId },
      data: { totpEnabledAt: new Date(), totpFailedAttempts: 0, totpLockedUntil: null },
    });
  }

  async clearTotp(userId: string): Promise<void> {
    await this.prisma.client.applicationUser.update({
      where: { id: userId },
      data: {
        totpSecretEncrypted: null,
        totpEnabledAt: null,
        totpFailedAttempts: 0,
        totpLockedUntil: null,
      },
    });
  }

  async recordTotpFailure(userId: string, failedAttempts: number, lockedUntil: Date | null): Promise<void> {
    await this.prisma.client.applicationUser.update({
      where: { id: userId },
      data: { totpFailedAttempts: failedAttempts, totpLockedUntil: lockedUntil },
    });
  }

  async clearTotpFailures(userId: string): Promise<void> {
    await this.prisma.client.applicationUser.update({
      where: { id: userId },
      data: { totpFailedAttempts: 0, totpLockedUntil: null },
    });
  }
}
