import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ApplicationUser, UserSession } from '@prisma/client';
import type { AppConfig } from '@ward-comms/config';
import {
  computeLockedUntil,
  computeTotpLockedUntil,
  isAccountLocked,
  isSessionValid,
  shouldTouchSession,
  isTotpEnabled,
  isTotpLocked,
  LOGIN_TICKET_TTL_MS,
  validatePasswordStrength,
  MOBILE_ACCESS_TOKEN_TTL_MS,
  MOBILE_REFRESH_TOKEN_TTL_MS,
  requiresWardCodeVerification,
  allowWardPathLogin,
  pickSolePlatformOperator,
  validateTotpCodeFormat,
  WEB_SESSION_TTL_MS,
} from '@ward-comms/domain';
import type { AuthUser, ClientType, MobileTokenPair } from '@ward-comms/validation';
import { AuditService } from '../audit/audit.service.js';
import { APP_CONFIG } from '../config/app-config.module.js';
import { generateOpaqueToken, hashOpaqueToken } from '../common/session-token.util.js';
import { InvalidSignedTokenError, signToken, verifyToken } from '../common/signed-token.util.js';
import { PasswordHasherService } from './password-hasher.service.js';
import { WardCodeHasherService } from './ward-code-hasher.service.js';
import { UnitCodeLookupService } from './unit-code-lookup.service.js';
import { SessionRepository, type SessionWithUser } from './repositories/session.repository.js';
import { ONLY_ADMINISTRATOR_MESSAGE, UserRepository } from './repositories/user.repository.js';
import { WardCodeRepository } from './repositories/ward-code.repository.js';
import {
  decryptProviderSecret,
  encryptProviderSecret,
} from '../providers/provider-credential-cipher.js';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from './totp-verifier.service.js';

export interface RequestContext {
  ipAddress: string | null;
  userAgent: string | null;
  /** Persistent per-device identifier (server-issued, non-secret cookie for web; app-generated for mobile). */
  deviceId: string;
  clientType: ClientType;
}

export type LoginOutcome =
  | { status: 'totp_required'; loginTicket: string }
  | { status: 'ward_code_required'; loginTicket: string }
  | {
      status: 'ok';
      user: AuthUser;
      tokens?: MobileTokenPair;
      sessionToken?: string;
      sessionExpiresAt: Date;
    };

interface TotpTicketPayload extends Record<string, unknown> {
  purpose: 'totp';
  userId: string;
  deviceId: string;
  skipWardBinding: boolean;
  /** Set when the user typed their unit's code at sign-in; it already proves the code. */
  verifiedCodeVersionId?: string | null;
}

interface LoginTicketPayload extends Record<string, unknown> {
  purpose: 'ward_code';
  userId: string;
  deviceId: string;
}

interface AccessTokenPayload extends Record<string, unknown> {
  purpose: 'access';
  sessionId: string;
  userId: string;
}

export class InvalidCredentialsError extends UnauthorizedException {
  constructor() {
    super('Invalid username or password.');
  }
}

export class AccountLockedError extends UnauthorizedException {
  constructor() {
    super('This account is temporarily locked due to repeated failed sign-in attempts.');
  }
}

export class AccountDisabledError extends ForbiddenException {
  constructor() {
    super('This account has been disabled.');
  }
}

/**
 * Orchestrates the Phase 4 authentication flows. Contains the
 * *application* logic (sequencing repositories, hashers, audit events);
 * the actual security rules it calls into (lockout thresholds, ward code
 * re-verification, session validity) are pure functions from
 * packages/domain.
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(UserRepository) private readonly users: UserRepository,
    @Inject(SessionRepository) private readonly sessions: SessionRepository,
    @Inject(WardCodeRepository) private readonly wardCodes: WardCodeRepository,
    @Inject(PasswordHasherService) private readonly passwordHasher: PasswordHasherService,
    @Inject(WardCodeHasherService) private readonly wardCodeHasher: WardCodeHasherService,
    @Inject(UnitCodeLookupService) private readonly unitCodes: UnitCodeLookupService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async login(
    username: string,
    password: string,
    context: RequestContext,
    unitCode?: string,
  ): Promise<LoginOutcome> {
    const skipWardBinding = unitCode === undefined;
    const { user, codeVersionId } = await this.resolveLoginUser(username, unitCode, context);

    if (!user) {
      // Spend the same Argon2 work a real password check would, so response
      // time does not reveal whether the unit code or the username missed.
      await this.passwordHasher.verifyAgainstDummy(password);
      // Generic failure — never reveal whether the username exists.
      await this.audit.record({
        action: 'auth.login.failure',
        entityType: 'ApplicationUser',
        metadata: { reason: 'unknown_username' },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
      throw new InvalidCredentialsError();
    }

    if (user.disabledAt) {
      await this.audit.record({
        wardId: user.wardId,
        actorUserId: user.id,
        action: 'auth.login.blocked_disabled',
        entityType: 'ApplicationUser',
        entityId: user.id,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
      throw new AccountDisabledError();
    }

    if (isAccountLocked(user.lockedUntil)) {
      await this.audit.record({
        wardId: user.wardId,
        actorUserId: user.id,
        action: 'auth.login.blocked_locked',
        entityType: 'ApplicationUser',
        entityId: user.id,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
      throw new AccountLockedError();
    }

    const passwordValid = await this.passwordHasher.verify(user.passwordHash, password);
    if (!passwordValid) {
      const failedAttempts = user.failedLoginAttempts + 1;
      const lockedUntil = computeLockedUntil(failedAttempts);
      await this.users.recordFailedLogin(user.id, failedAttempts, lockedUntil);
      await this.audit.record({
        wardId: user.wardId,
        actorUserId: user.id,
        action: 'auth.login.failure',
        entityType: 'ApplicationUser',
        entityId: user.id,
        metadata: { reason: 'invalid_password', failedAttempts, locked: lockedUntil !== null },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
      throw new InvalidCredentialsError();
    }

    await this.audit.record({
      wardId: user.wardId,
      actorUserId: user.id,
      action: 'auth.login.password_verified',
      entityType: 'ApplicationUser',
      entityId: user.id,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return this.continueAfterPasswordVerified(user, context, skipWardBinding, codeVersionId);
  }

  /**
   * No unit code means platform-operator sign-in. Otherwise the code alone
   * picks the unit (ward, stake, region or district), and the username is
   * looked up only inside that unit.
   */
  private async resolveLoginUser(
    username: string,
    unitCode: string | undefined,
    context: RequestContext,
  ): Promise<{ user: ApplicationUser | null; codeVersionId: string | null }> {
    if (unitCode === undefined) {
      const operators = await this.users.findActivePlatformOperators();
      return { user: pickSolePlatformOperator(operators, username), codeVersionId: null };
    }

    const resolution = await this.unitCodes.resolve(unitCode);
    if (resolution.kind === 'ambiguous') {
      // Two units share this code (possible only for codes set before
      // uniqueness was enforced). Refuse rather than guess, and leave a
      // signal operators can act on. The code itself is never recorded.
      await this.audit.record({
        action: 'auth.login.ambiguous_unit_code',
        entityType: 'WardCodeVersion',
        metadata: { unitIds: resolution.unitIds },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
      return { user: null, codeVersionId: null };
    }
    if (resolution.kind === 'none') {
      return { user: null, codeVersionId: null };
    }
    const codeVersion = resolution.version;
    const user = await this.users.findActiveByUsernameInUnit(codeVersion.wardId, username);
    if (!user) {
      return { user: null, codeVersionId: null };
    }
    const isPlatformAdmin = await this.users.hasRole(user.id, 'PlatformAdmin');
    if (!allowWardPathLogin(isPlatformAdmin)) {
      return { user: null, codeVersionId: null };
    }
    return { user, codeVersionId: codeVersion.id };
  }

  async verifyTotp(
    loginTicket: string,
    code: string,
    context: RequestContext,
  ): Promise<LoginOutcome> {
    if (!validateTotpCodeFormat(code)) {
      throw new UnauthorizedException('Enter the 6-digit code from your authenticator app.');
    }

    let payload: TotpTicketPayload;
    try {
      payload = verifyToken<TotpTicketPayload>(loginTicket, this.config.session.secret);
    } catch (error) {
      if (error instanceof InvalidSignedTokenError) {
        throw new UnauthorizedException('This sign-in attempt has expired. Please sign in again.');
      }
      throw error;
    }

    if (payload.purpose !== 'totp' || payload.deviceId !== context.deviceId) {
      throw new UnauthorizedException(
        'This sign-in attempt is no longer valid. Please sign in again.',
      );
    }

    const user = await this.users.findById(payload.userId);
    if (!user || user.disabledAt || !isTotpEnabled(user)) {
      throw new InvalidCredentialsError();
    }

    if (isTotpLocked(user.totpLockedUntil)) {
      throw new UnauthorizedException('Too many incorrect authenticator codes. Try again later.');
    }

    const secret = this.decryptTotpSecret(user.totpSecretEncrypted);
    if (!verifyTotpCode(secret, code)) {
      const failedAttempts = user.totpFailedAttempts + 1;
      const lockedUntil = computeTotpLockedUntil(failedAttempts);
      await this.users.recordTotpFailure(user.id, failedAttempts, lockedUntil);
      await this.audit.record({
        wardId: user.wardId,
        actorUserId: user.id,
        action: 'auth.totp.failure',
        entityType: 'ApplicationUser',
        entityId: user.id,
        metadata: { failedAttempts, locked: lockedUntil !== null },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
      throw new UnauthorizedException('Incorrect authenticator code.');
    }

    await this.users.clearTotpFailures(user.id);
    await this.audit.record({
      wardId: user.wardId,
      actorUserId: user.id,
      action: 'auth.totp.verified',
      entityType: 'ApplicationUser',
      entityId: user.id,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return this.continueAfterTotpVerified(
      user,
      context,
      payload.skipWardBinding === true,
      payload.verifiedCodeVersionId ?? null,
    );
  }

  private async continueAfterPasswordVerified(
    user: ApplicationUser,
    context: RequestContext,
    skipWardBinding: boolean,
    verifiedCodeVersionId: string | null,
  ): Promise<LoginOutcome> {
    if (isTotpEnabled(user)) {
      const loginTicket = signToken<TotpTicketPayload>(
        {
          purpose: 'totp',
          userId: user.id,
          deviceId: context.deviceId,
          skipWardBinding,
          verifiedCodeVersionId,
        },
        this.config.session.secret,
        LOGIN_TICKET_TTL_MS,
      );
      await this.audit.record({
        wardId: user.wardId,
        actorUserId: user.id,
        action: 'auth.login.totp_required',
        entityType: 'ApplicationUser',
        entityId: user.id,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
      return { status: 'totp_required', loginTicket };
    }

    return this.continueAfterTotpVerified(user, context, skipWardBinding, verifiedCodeVersionId);
  }

  private async continueAfterTotpVerified(
    user: ApplicationUser,
    context: RequestContext,
    skipWardBinding: boolean,
    verifiedCodeVersionId: string | null = null,
  ): Promise<LoginOutcome> {
    const activeWardCodeVersion = await this.wardCodes.findActiveVersion(user.wardId);
    if (verifiedCodeVersionId !== null) {
      // The code was typed at sign-in. Accept it only if it is still the
      // unit's active code (it may have been rotated during a TOTP step).
      if (activeWardCodeVersion?.id !== verifiedCodeVersionId) {
        await this.audit.record({
          wardId: user.wardId,
          actorUserId: user.id,
          action: 'auth.login.unit_code_rotated_mid_login',
          entityType: 'ApplicationUser',
          entityId: user.id,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        });
        throw new UnauthorizedException(
          'Your unit’s sign-in code changed. Please sign in again with the new code.',
        );
      }
      await this.audit.record({
        wardId: user.wardId,
        actorUserId: user.id,
        action: 'auth.login.ward_code_verified',
        entityType: 'ApplicationUser',
        entityId: user.id,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
      return this.completeLogin(user, verifiedCodeVersionId, context);
    }
    if (activeWardCodeVersion) {
      const lastVerifiedSession = await this.sessions.findLatestVerifiedForDevice(
        user.id,
        context.deviceId,
      );
      const wardCodeRequired = requiresWardCodeVerification({
        lastVerifiedWardCodeVersionId: lastVerifiedSession?.wardCodeVersionId ?? null,
        activeWardCodeVersionId: activeWardCodeVersion.id,
        skipWardBinding,
      });

      if (wardCodeRequired) {
        const loginTicket = signToken<LoginTicketPayload>(
          { purpose: 'ward_code', userId: user.id, deviceId: context.deviceId },
          this.config.session.secret,
          LOGIN_TICKET_TTL_MS,
        );
        await this.audit.record({
          wardId: user.wardId,
          actorUserId: user.id,
          action: 'auth.login.ward_code_required',
          entityType: 'ApplicationUser',
          entityId: user.id,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        });
        return { status: 'ward_code_required', loginTicket };
      }

      return this.completeLogin(user, activeWardCodeVersion.id, context);
    }

    return this.completeLogin(user, null, context);
  }

  async verifyWardCode(
    loginTicket: string,
    wardCode: string,
    context: RequestContext,
  ): Promise<LoginOutcome> {
    let payload: LoginTicketPayload;
    try {
      payload = verifyToken<LoginTicketPayload>(loginTicket, this.config.session.secret);
    } catch (error) {
      if (error instanceof InvalidSignedTokenError) {
        throw new UnauthorizedException('This sign-in attempt has expired. Please sign in again.');
      }
      throw error;
    }

    if (payload.purpose !== 'ward_code' || payload.deviceId !== context.deviceId) {
      throw new UnauthorizedException(
        'This sign-in attempt is no longer valid. Please sign in again.',
      );
    }

    const user = await this.users.findById(payload.userId);
    if (!user || user.disabledAt) {
      throw new InvalidCredentialsError();
    }

    const activeWardCodeVersion = await this.wardCodes.findActiveVersion(user.wardId);
    if (!activeWardCodeVersion) {
      throw new UnauthorizedException('No ward code has been configured for this ward.');
    }

    const wardCodeValid = await this.wardCodeHasher.verify(
      activeWardCodeVersion.codeHash,
      wardCode,
    );
    if (!wardCodeValid) {
      await this.audit.record({
        wardId: user.wardId,
        actorUserId: user.id,
        action: 'auth.ward_code.failure',
        entityType: 'ApplicationUser',
        entityId: user.id,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });
      throw new UnauthorizedException('Incorrect ward code.');
    }

    await this.audit.record({
      wardId: user.wardId,
      actorUserId: user.id,
      action: 'auth.ward_code.verified',
      entityType: 'ApplicationUser',
      entityId: user.id,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return this.completeLogin(user, activeWardCodeVersion.id, context);
  }

  private async completeLogin(
    user: ApplicationUser,
    wardCodeVersionId: string | null,
    context: RequestContext,
  ): Promise<LoginOutcome> {
    await this.users.recordSuccessfulLogin(user.id);

    const authUser = await this.buildAuthUser(user);

    if (context.clientType === 'mobile') {
      const refreshToken = generateOpaqueToken();
      const refreshTokenHash = hashOpaqueToken(refreshToken);
      const session = await this.createSessionRow(
        user.id,
        refreshTokenHash,
        refreshTokenHash,
        wardCodeVersionId,
        context,
        MOBILE_REFRESH_TOKEN_TTL_MS,
      );

      const accessToken = this.issueAccessToken(session, user.id);

      await this.audit.record({
        wardId: user.wardId,
        actorUserId: user.id,
        action: 'auth.login.success',
        entityType: 'UserSession',
        entityId: session.id,
        metadata: { clientType: 'mobile' },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });

      return {
        status: 'ok',
        user: authUser,
        sessionExpiresAt: session.expiresAt,
        tokens: {
          accessToken,
          refreshToken,
          accessTokenExpiresAt: new Date(Date.now() + MOBILE_ACCESS_TOKEN_TTL_MS).toISOString(),
        },
      };
    }

    const sessionToken = generateOpaqueToken();
    const sessionTokenHash = hashOpaqueToken(sessionToken);
    const session = await this.createSessionRow(
      user.id,
      sessionTokenHash,
      null,
      wardCodeVersionId,
      context,
      WEB_SESSION_TTL_MS,
    );

    await this.audit.record({
      wardId: user.wardId,
      actorUserId: user.id,
      action: 'auth.login.success',
      entityType: 'UserSession',
      entityId: session.id,
      metadata: { clientType: 'web' },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return { status: 'ok', user: authUser, sessionToken, sessionExpiresAt: session.expiresAt };
  }

  private async createSessionRow(
    userId: string,
    sessionTokenHash: string,
    refreshTokenHash: string | null,
    wardCodeVersionId: string | null,
    context: RequestContext,
    ttlMs: number,
  ): Promise<UserSession> {
    return this.sessions.create({
      userId,
      sessionTokenHash,
      refreshTokenHash,
      deviceId: context.deviceId,
      wardCodeVersionId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      expiresAt: new Date(Date.now() + ttlMs),
    });
  }

  private issueAccessToken(session: UserSession, userId: string): string {
    return signToken<AccessTokenPayload>(
      { purpose: 'access', sessionId: session.id, userId },
      this.config.session.secret,
      MOBILE_ACCESS_TOKEN_TTL_MS,
    );
  }

  async refresh(
    refreshToken: string,
    context: RequestContext,
  ): Promise<{ tokens: MobileTokenPair }> {
    const refreshTokenHash = hashOpaqueToken(refreshToken);
    const session = await this.sessions.findByRefreshTokenHash(refreshTokenHash);

    if (!session || !isSessionValid(session)) {
      throw new UnauthorizedException('This session is no longer valid. Please sign in again.');
    }

    const newRefreshToken = generateOpaqueToken();
    const newRefreshTokenHash = hashOpaqueToken(newRefreshToken);
    await this.sessions.rotateRefreshToken(
      session.id,
      newRefreshTokenHash,
      new Date(Date.now() + MOBILE_REFRESH_TOKEN_TTL_MS),
    );

    const accessToken = this.issueAccessToken(session, session.userId);

    await this.audit.record({
      actorUserId: session.userId,
      action: 'auth.token.refreshed',
      entityType: 'UserSession',
      entityId: session.id,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return {
      tokens: {
        accessToken,
        refreshToken: newRefreshToken,
        accessTokenExpiresAt: new Date(Date.now() + MOBILE_ACCESS_TOKEN_TTL_MS).toISOString(),
      },
    };
  }

  async validateAccessToken(
    accessToken: string,
  ): Promise<{ user: AuthUser; session: UserSession }> {
    let payload: AccessTokenPayload;
    try {
      payload = verifyToken<AccessTokenPayload>(accessToken, this.config.session.secret);
    } catch {
      throw new UnauthorizedException('Invalid or expired access token.');
    }

    const found = await this.sessions.findWithUser({ id: payload.sessionId });
    if (!found || !isSessionValid(found.session) || found.session.userId !== payload.userId) {
      throw new UnauthorizedException('This session is no longer valid.');
    }
    return this.authorizedSession(found);
  }

  /**
   * Runs on every cookie-authenticated request, so it does one database read
   * (session, user, unit and permissions together) and writes `lastUsedAt`
   * only when it is stale (see shouldTouchSession).
   */
  async validateSessionToken(sessionToken: string): Promise<{ user: AuthUser; session: UserSession }> {
    const found = await this.sessions.findWithUser({ sessionTokenHash: hashOpaqueToken(sessionToken) });
    if (!found || !isSessionValid(found.session)) {
      throw new UnauthorizedException('This session is no longer valid.');
    }
    if (shouldTouchSession(found.session.lastUsedAt)) {
      await this.sessions.touchLastUsed(found.session.id);
    }
    return this.authorizedSession(found);
  }

  private authorizedSession(found: SessionWithUser): { user: AuthUser; session: UserSession } {
    if (found.user.disabledAt) {
      throw new UnauthorizedException('This account is no longer active.');
    }
    return {
      user: {
        ...this.toAuthUser(found.user, found.permissionKeys),
        ...(found.unit ? { unitName: found.unit.name, unitLevel: found.unit.level } : {}),
      },
      session: found.session,
    };
  }

  private async buildAuthUser(user: ApplicationUser): Promise<AuthUser> {
    const [permissionKeys, unit] = await Promise.all([
      this.users.getPermissionKeys(user.id),
      this.users.findUnitSummary(user.wardId),
    ]);
    return {
      ...this.toAuthUser(user, permissionKeys),
      ...(unit ? { unitName: unit.name, unitLevel: unit.level } : {}),
    };
  }

  private toAuthUser(user: ApplicationUser, permissionKeys: string[]): AuthUser {
    return {
      id: user.id,
      wardId: user.wardId,
      username: user.username,
      displayName: user.displayName,
      permissions: permissionKeys,
      totpEnabled: isTotpEnabled(user),
      email: user.email,
      emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
    };
  }

  private decryptTotpSecret(encrypted: string | null): string {
    if (!encrypted) {
      throw new UnauthorizedException(
        'Two-factor authentication is not configured for this account.',
      );
    }
    return decryptProviderSecret(encrypted, this.config.providerCredentialsEncryptionKey);
  }

  private encryptTotpSecret(secret: string): string {
    return encryptProviderSecret(secret, this.config.providerCredentialsEncryptionKey);
  }

  async getTotpStatus(userId: string): Promise<{ enabled: boolean; pendingEnrollment: boolean }> {
    const user = await this.users.findById(userId);
    if (!user) {
      throw new UnauthorizedException('User not found.');
    }
    return {
      enabled: isTotpEnabled(user),
      pendingEnrollment: user.totpSecretEncrypted !== null && user.totpEnabledAt === null,
    };
  }

  async beginTotpEnrollment(userId: string): Promise<{ otpauthUrl: string; secret: string }> {
    const user = await this.requireActiveUser(userId);
    if (isTotpEnabled(user)) {
      throw new ForbiddenException('Two-factor authentication is already enabled.');
    }

    const secret = generateTotpSecret();
    await this.users.setTotpSecretEncrypted(user.id, this.encryptTotpSecret(secret));

    await this.audit.record({
      wardId: user.wardId,
      actorUserId: user.id,
      action: 'auth.totp.enrollment_started',
      entityType: 'ApplicationUser',
      entityId: user.id,
    });

    return {
      otpauthUrl: buildOtpAuthUri({
        issuer: this.config.appName,
        accountName: user.username,
        secret,
      }),
      secret,
    };
  }

  async confirmTotpEnrollment(
    userId: string,
    code: string,
    context: RequestContext,
  ): Promise<void> {
    const user = await this.requireActiveUser(userId);
    if (!validateTotpCodeFormat(code)) {
      throw new UnauthorizedException('Enter the 6-digit code from your authenticator app.');
    }

    const freshUser = await this.users.findById(user.id);
    if (!freshUser?.totpSecretEncrypted) {
      throw new UnauthorizedException('Start two-factor setup before confirming.');
    }

    const secret = this.decryptTotpSecret(freshUser.totpSecretEncrypted);
    if (!verifyTotpCode(secret, code)) {
      throw new UnauthorizedException('Incorrect authenticator code.');
    }

    await this.users.confirmTotpEnabled(user.id);
    await this.sessions.revokeAllForUser(user.id);

    await this.audit.record({
      wardId: user.wardId,
      actorUserId: user.id,
      action: 'auth.totp.enrolled',
      entityType: 'ApplicationUser',
      entityId: user.id,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  }

  async disableTotp(
    userId: string,
    password: string,
    code: string,
    context: RequestContext,
  ): Promise<void> {
    const user = await this.requireActiveUser(userId);
    if (!isTotpEnabled(user)) {
      throw new ForbiddenException('Two-factor authentication is not enabled.');
    }

    const passwordValid = await this.passwordHasher.verify(user.passwordHash, password);
    if (!passwordValid) {
      throw new UnauthorizedException('Incorrect password.');
    }

    const secret = this.decryptTotpSecret(user.totpSecretEncrypted);
    if (!verifyTotpCode(secret, code)) {
      throw new UnauthorizedException('Incorrect authenticator code.');
    }

    await this.users.clearTotp(user.id);
    await this.sessions.revokeAllForUser(user.id);

    await this.audit.record({
      wardId: user.wardId,
      actorUserId: user.id,
      action: 'auth.totp.disabled',
      entityType: 'ApplicationUser',
      entityId: user.id,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  }

  async changeOwnPassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    context: RequestContext,
  ): Promise<void> {
    const user = await this.requireActiveUser(userId);

    const currentValid = await this.passwordHasher.verify(user.passwordHash, currentPassword);
    if (!currentValid) {
      throw new UnauthorizedException('Incorrect current password.');
    }

    const passwordCheck = validatePasswordStrength(newPassword);
    if (!passwordCheck.valid) {
      throw new BadRequestException(passwordCheck.errors.join(' '));
    }

    if (currentPassword === newPassword) {
      throw new BadRequestException(
        'Choose a password that is different from your current password.',
      );
    }

    const passwordHash = await this.passwordHasher.hash(newPassword);
    await this.users.setPasswordHash(userId, passwordHash);
    await this.sessions.revokeAllForUser(userId);

    await this.audit.record({
      wardId: user.wardId,
      actorUserId: userId,
      action: 'account.password_changed',
      entityType: 'ApplicationUser',
      entityId: userId,
      metadata: { sessionsRevoked: true },
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  }

  private async requireActiveUser(userId: string): Promise<ApplicationUser> {
    const user = await this.users.findById(userId);
    if (!user || user.disabledAt || user.archivedAt) {
      throw new UnauthorizedException('User not found.');
    }
    return user;
  }

  async logout(sessionId: string, actorUserId: string, context: RequestContext): Promise<void> {
    await this.sessions.revoke(sessionId);
    await this.audit.record({
      actorUserId,
      action: 'auth.logout',
      entityType: 'UserSession',
      entityId: sessionId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  }

  async listSessions(userId: string): Promise<UserSession[]> {
    return this.sessions.listActiveForUser(userId);
  }

  async revokeSession(
    sessionId: string,
    requestingUserId: string,
    context: RequestContext,
  ): Promise<void> {
    const session = await this.sessions.findById(sessionId);
    if (!session || session.userId !== requestingUserId) {
      throw new ForbiddenException('You may only revoke your own sessions.');
    }
    await this.sessions.revoke(sessionId);
    await this.audit.record({
      actorUserId: requestingUserId,
      action: 'auth.session.revoked',
      entityType: 'UserSession',
      entityId: sessionId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  }

  /**
   * Disables an account in the actor's own unit. A user in another unit is
   * reported as not found, so the endpoint cannot be used to probe other
   * tenants' user ids.
   */
  async disableAccount(
    targetUserId: string,
    actor: { userId: string; wardId: string },
    context: RequestContext,
  ): Promise<void> {
    const target = await this.users.findById(targetUserId);
    if (!target || target.wardId !== actor.wardId) {
      throw new NotFoundException('User not found.');
    }
    if (await this.users.isOnlyActiveAdministrator(target.wardId, targetUserId)) {
      throw new ConflictException(ONLY_ADMINISTRATOR_MESSAGE);
    }
    const actorUserId = actor.userId;
    await this.users.disable(targetUserId);
    await this.sessions.revokeAllForUser(targetUserId);
    await this.audit.record({
      wardId: target.wardId,
      actorUserId,
      action: 'auth.user.disabled',
      entityType: 'ApplicationUser',
      entityId: targetUserId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  }

  /** Re-enables an account in the actor's own unit (see disableAccount). */
  async enableAccount(
    targetUserId: string,
    actor: { userId: string; wardId: string },
    context: RequestContext,
  ): Promise<void> {
    const target = await this.users.findById(targetUserId);
    if (!target || target.wardId !== actor.wardId) {
      throw new NotFoundException('User not found.');
    }
    const actorUserId = actor.userId;
    await this.users.enable(targetUserId);
    await this.audit.record({
      wardId: target.wardId,
      actorUserId,
      action: 'auth.user.enabled',
      entityType: 'ApplicationUser',
      entityId: targetUserId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });
  }
}
