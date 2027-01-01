import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface BetaInviteCode {
  codeId: string;
  label: string;
  note?: string;
  maxUses: number;
  usedCount: number;
  revoked: boolean;
  revokedAt?: string | null;
  expiresAt: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface BetaRedemptionRecord {
  redemptionId: string;
  codeId: string;
  accessId: string;
  accountKey: string;
  profileId: string;
  firebaseUid?: string;
  email?: string;
  displayName?: string;
  redeemedAt: string;
}

export interface BetaUserAccessRecord {
  accessId: string;
  accountKey: string;
  profileId: string;
  firebaseUid?: string;
  email?: string;
  displayName?: string;
  codeId: string;
  tokenHash: string;
  status: 'active' | 'revoked';
  redeemedAt: string;
  revokedAt?: string | null;
  revokedReason?: string;
}

export interface FailedRedemptionEvent {
  id: string;
  codeHint: string;
  reason: string;
  ipHash: string;
  timestamp: string;
}

export interface BetaAnalyticsSummary {
  inviteGateEnabled: boolean;
  totalCodes: number;
  activeCodes: number;
  exhaustedCodes: number;
  expiredCodes: number;
  revokedCodes: number;
  totalSeats: number;
  redeemedSeats: number;
  remainingActiveSeats: number;
  totalRegisteredUsers: number;
  activeUsers: number;
  revokedUsers: number;
  totalFailedAttempts: number;
  activeLockouts: number;
  conversionRatePercent: number;
  recentRedemptions: BetaRedemptionRecord[];
  recentFailures: FailedRedemptionEvent[];
}

interface PersistedBetaState {
  inviteGateEnabled: boolean;
  adminPasscodeHash: string | null;
  codes: BetaInviteCode[];
  redemptions: BetaRedemptionRecord[];
  accesses: BetaUserAccessRecord[];
  failures: FailedRedemptionEvent[];
  totalFailedAttempts: number;
}

export interface BetaAccessStatusResult {
  inviteGateEnabled: boolean;
  authorized: boolean;
  reason?: string;
  access?: {
    accessId: string;
    codeId: string;
    accountKey: string;
    profileId: string;
    firebaseUid?: string;
    email?: string;
    displayName?: string;
    status: 'active' | 'revoked';
    redeemedAt: string;
  };
}

interface FailureBucket {
  count: number;
  firstFailureAt: number;
  lockedUntil: number;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_ID_REGEX = /^[A-Z0-9_-]{6,32}$/;
const MAX_FAILURE_LOG = 100;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const MAX_CONSECUTIVE_FAILURES = 5;
const MAX_TRACKED_IP_BUCKETS = 10_000;

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function hashIp(ip: string): string {
  return sha256Hex(ip || 'unknown').slice(0, 12);
}

export function normalizeBetaCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase();
}

export function isValidBetaCodeFormat(code: string): boolean {
  return CODE_ID_REGEX.test(code);
}

export function maskCodeHint(code: string): string {
  const clean = normalizeBetaCode(code);
  if (clean.length <= 4) return '****';
  return `${clean.slice(0, 4)}****${clean.slice(-2)}`;
}

export function generateInviteCodeString(): string {
  const bytes = crypto.randomBytes(8);
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i += 1) {
    part1 += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    part2 += CODE_ALPHABET[bytes[i + 4] % CODE_ALPHABET.length];
  }
  return `ARIA-${part1}-${part2}`;
}

function hashPasscodeScrypt(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasscodeScrypt(passcode: string, storedHash: string): boolean {
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(passcode, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function secureStringEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class BetaInviteService {
  private readonly storePath: string;
  private state: PersistedBetaState;
  private lockTail: Promise<void> = Promise.resolve();
  private readonly sessionSecret: Buffer;
  private readonly failureBuckets = new Map<string, FailureBucket>();
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor(storePath = path.resolve(process.cwd(), '.aria-data', 'beta-invites.json')) {
    this.storePath = storePath;
    this.sessionSecret = crypto.randomBytes(32);
    this.state = this.loadState();

    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, bucket] of this.failureBuckets.entries()) {
        if (now > bucket.lockedUntil && now - bucket.firstFailureAt > FAILURE_WINDOW_MS) {
          this.failureBuckets.delete(key);
        }
      }
    }, 5 * 60 * 1000);
    if (typeof this.cleanupTimer.unref === 'function') {
      this.cleanupTimer.unref();
    }
  }

  private withLock<T>(task: () => Promise<T> | T): Promise<T> {
    const run = this.lockTail.then(() => task());
    this.lockTail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private loadState(): PersistedBetaState {
    const fallback: PersistedBetaState = {
      inviteGateEnabled: false,
      adminPasscodeHash: null,
      codes: [],
      redemptions: [],
      accesses: [],
      failures: [],
      totalFailedAttempts: 0,
    };
    try {
      if (!fs.existsSync(this.storePath)) return fallback;
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedBetaState>;
      return {
        inviteGateEnabled: Boolean(parsed.inviteGateEnabled),
        adminPasscodeHash:
          typeof parsed.adminPasscodeHash === 'string' ? parsed.adminPasscodeHash : null,
        codes: Array.isArray(parsed.codes) ? parsed.codes : [],
        redemptions: Array.isArray(parsed.redemptions) ? parsed.redemptions : [],
        accesses: Array.isArray(parsed.accesses) ? parsed.accesses : [],
        failures: Array.isArray(parsed.failures) ? parsed.failures.slice(0, MAX_FAILURE_LOG) : [],
        totalFailedAttempts: Number.isFinite(parsed.totalFailedAttempts)
          ? Number(parsed.totalFailedAttempts)
          : 0,
      };
    } catch {
      return fallback;
    }
  }

  private saveState(): void {
    const dir = path.dirname(this.storePath);
    fs.mkdirSync(dir, {recursive: true});
    const tmp = `${this.storePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.storePath);
  }

  private getLockoutRemainingSeconds(ip: string): number {
    const bucket = this.failureBuckets.get(hashIp(ip));
    if (!bucket) return 0;
    const now = Date.now();
    if (bucket.lockedUntil > now) {
      return Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000));
    }
    return 0;
  }

  private recordFailure(ip: string, code: string, reason: string): number {
    const now = Date.now();
    const key = hashIp(ip);
    let bucket = this.failureBuckets.get(key);
    if (!bucket || now - bucket.firstFailureAt > FAILURE_WINDOW_MS) {
      if (this.failureBuckets.size >= MAX_TRACKED_IP_BUCKETS) {
        const oldest = this.failureBuckets.keys().next().value;
        if (oldest) this.failureBuckets.delete(oldest);
      }
      bucket = {count: 1, firstFailureAt: now, lockedUntil: 0};
      this.failureBuckets.set(key, bucket);
    } else {
      bucket.count += 1;
    }

    if (bucket.count >= MAX_CONSECUTIVE_FAILURES) {
      bucket.lockedUntil = now + LOCKOUT_DURATION_MS;
    }

    this.state.totalFailedAttempts += 1;
    this.state.failures.unshift({
      id: `fail-${now}-${crypto.randomBytes(3).toString('hex')}`,
      codeHint: maskCodeHint(code),
      reason,
      ipHash: key,
      timestamp: new Date(now).toISOString(),
    });
    this.state.failures = this.state.failures.slice(0, MAX_FAILURE_LOG);
    this.saveState();

    return bucket.lockedUntil > now ? Math.ceil((bucket.lockedUntil - now) / 1000) : 0;
  }

  private clearFailureBucket(ip: string): void {
    this.failureBuckets.delete(hashIp(ip));
  }

  public getAdminAuthMode(): {
    envConfigured: boolean;
    claimed: boolean;
    needsClaim: boolean;
  } {
    const envPasscode = (process.env.ARIA_ADMIN_PASSCODE || '').trim();
    const envConfigured = envPasscode.length > 0;
    const claimed = Boolean(this.state.adminPasscodeHash);
    return {
      envConfigured,
      claimed,
      needsClaim: !envConfigured && !claimed,
    };
  }

  public async claimAdminPasscode(passcode: string): Promise<{adminToken: string; expiresAt: string}> {
    return this.withLock(() => {
      const envPasscode = (process.env.ARIA_ADMIN_PASSCODE || '').trim();
      if (envPasscode) {
        throw new Error('Admin passcode is already managed by server environment configuration.');
      }
      if (this.state.adminPasscodeHash) {
        throw new Error('Admin passcode has already been claimed.');
      }
      const cleaned = passcode.trim();
      if (cleaned.length < 8 || cleaned.length > 128) {
        throw new Error('Admin passcode must be between 8 and 128 characters.');
      }
      this.state.adminPasscodeHash = hashPasscodeScrypt(cleaned);
      this.saveState();
      return this.issueAdminSessionToken('local-admin');
    });
  }

  public loginWithPasscode(passcode: string): {adminToken: string; expiresAt: string} | null {
    const cleaned = passcode.trim();
    if (!cleaned) return null;
    const envPasscode = (process.env.ARIA_ADMIN_PASSCODE || '').trim();
    if (envPasscode) {
      return secureStringEquals(cleaned, envPasscode)
        ? this.issueAdminSessionToken('env-admin')
        : null;
    }
    if (!this.state.adminPasscodeHash) return null;
    return verifyPasscodeScrypt(cleaned, this.state.adminPasscodeHash)
      ? this.issueAdminSessionToken('claimed-admin')
      : null;
  }

  public issueAdminSessionToken(subject: string): {adminToken: string; expiresAt: string} {
    const expMs = Date.now() + 4 * 60 * 60 * 1000;
    const payload = Buffer.from(
      JSON.stringify({sub: subject, role: 'admin', exp: expMs}),
      'utf8'
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(payload)
      .digest('base64url');
    return {
      adminToken: `${payload}.${sig}`,
      expiresAt: new Date(expMs).toISOString(),
    };
  }

  public verifyAdminSessionToken(token: string): {sub: string} | null {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    const expectedSig = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(payloadB64)
      .digest('base64url');
    if (!secureStringEquals(sigB64, expectedSig)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
        sub?: string;
        role?: string;
        exp?: number;
      };
      if (parsed.role !== 'admin' || !parsed.sub || !parsed.exp || Date.now() > parsed.exp) {
        return null;
      }
      return {sub: parsed.sub};
    } catch {
      return null;
    }
  }

  public async setInviteGateEnabled(enabled: boolean): Promise<{inviteGateEnabled: boolean}> {
    return this.withLock(() => {
      this.state.inviteGateEnabled = Boolean(enabled);
      this.saveState();
      return {inviteGateEnabled: this.state.inviteGateEnabled};
    });
  }

  public async createInviteCode(input: {
    codeId?: string;
    label?: string;
    note?: string;
    maxUses?: number;
    expiresInDays?: number;
    expiresAt?: string;
    createdBy?: string;
  }): Promise<BetaInviteCode> {
    return this.withLock(() => {
      let codeId = input.codeId ? normalizeBetaCode(input.codeId) : '';
      if (codeId) {
        if (!isValidBetaCodeFormat(codeId)) {
          throw new Error(
            'Invitation code must be 6–32 uppercase letters, numbers, hyphens, or underscores.'
          );
        }
        if (this.state.codes.some((c) => c.codeId === codeId)) {
          throw new Error('That invitation code already exists.');
        }
      } else {
        do {
          codeId = generateInviteCodeString();
        } while (this.state.codes.some((c) => c.codeId === codeId));
      }

      const rawMaxUses = Number(input.maxUses ?? 1);
      if (!Number.isInteger(rawMaxUses) || rawMaxUses < 1 || rawMaxUses > 10_000) {
        throw new Error('Max uses must be an integer between 1 and 10,000.');
      }

      let expiresIso: string;
      if (input.expiresAt) {
        const parsed = new Date(input.expiresAt);
        if (Number.isNaN(parsed.getTime())) {
          throw new Error('Expiration timestamp must be a valid ISO date.');
        }
        expiresIso = parsed.toISOString();
      } else {
        const daysRaw = Number(input.expiresInDays ?? 14);
        const days = Number.isFinite(daysRaw) ? Math.max(1, Math.min(365, daysRaw)) : 14;
        expiresIso = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
      }

      const label =
        typeof input.label === 'string' && input.label.trim()
          ? input.label.trim().slice(0, 100)
          : rawMaxUses === 1
            ? 'Single-use beta invite'
            : `Cohort invite (${rawMaxUses} seats)`;

      const note =
        typeof input.note === 'string' && input.note.trim()
          ? input.note.trim().slice(0, 200)
          : undefined;

      const nowIso = new Date().toISOString();
      const created: BetaInviteCode = {
        codeId,
        label,
        ...(note ? {note} : {}),
        maxUses: rawMaxUses,
        usedCount: 0,
        revoked: false,
        revokedAt: null,
        expiresAt: expiresIso,
        createdBy: (input.createdBy || 'admin').slice(0, 128),
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      this.state.codes.unshift(created);
      this.saveState();
      return created;
    });
  }

  public async validateInviteCode(params: {
    code: string;
    ip: string;
  }): Promise<{
    valid: boolean;
    status: 'valid' | 'invalid' | 'expired' | 'revoked' | 'exhausted' | 'locked';
    message: string;
    retryAfterSeconds?: number;
    code?: {
      codeId: string;
      label: string;
      remainingUses: number;
      maxUses: number;
      expiresAt: string;
    };
  }> {
    const lockoutSec = this.getLockoutRemainingSeconds(params.ip);
    if (lockoutSec > 0) {
      return {
        valid: false,
        status: 'locked',
        retryAfterSeconds: lockoutSec,
        message: 'Too many failed code checks. Please wait before trying again.',
      };
    }

    const codeId = normalizeBetaCode(params.code);
    if (!isValidBetaCodeFormat(codeId)) {
      const locked = this.recordFailure(params.ip, params.code, 'invalid_format');
      return {
        valid: false,
        status: locked > 0 ? 'locked' : 'invalid',
        ...(locked > 0 ? {retryAfterSeconds: locked} : {}),
        message:
          locked > 0
            ? 'Too many failed attempts. Temporarily paused.'
            : 'Invalid or unavailable invitation code.',
      };
    }

    const found = this.state.codes.find((c) => c.codeId === codeId);
    if (!found) {
      const locked = this.recordFailure(params.ip, codeId, 'not_found');
      return {
        valid: false,
        status: locked > 0 ? 'locked' : 'invalid',
        ...(locked > 0 ? {retryAfterSeconds: locked} : {}),
        message:
          locked > 0
            ? 'Too many failed attempts. Temporarily paused.'
            : 'Invalid or unavailable invitation code.',
      };
    }

    if (found.revoked) {
      const locked = this.recordFailure(params.ip, codeId, 'revoked');
      return {
        valid: false,
        status: locked > 0 ? 'locked' : 'revoked',
        ...(locked > 0 ? {retryAfterSeconds: locked} : {}),
        message: 'This invitation code has been revoked.',
      };
    }

    if (Date.now() >= new Date(found.expiresAt).getTime()) {
      const locked = this.recordFailure(params.ip, codeId, 'expired');
      return {
        valid: false,
        status: locked > 0 ? 'locked' : 'expired',
        ...(locked > 0 ? {retryAfterSeconds: locked} : {}),
        message: 'This invitation code has expired.',
      };
    }

    if (found.usedCount >= found.maxUses) {
      const locked = this.recordFailure(params.ip, codeId, 'exhausted');
      return {
        valid: false,
        status: locked > 0 ? 'locked' : 'exhausted',
        ...(locked > 0 ? {retryAfterSeconds: locked} : {}),
        message: 'This invitation code has already been redeemed.',
      };
    }

    return {
      valid: true,
      status: 'valid',
      message: 'Invitation code is valid and ready to redeem.',
      code: {
        codeId: found.codeId,
        label: found.label,
        remainingUses: found.maxUses - found.usedCount,
        maxUses: found.maxUses,
        expiresAt: found.expiresAt,
      },
    };
  }

  /**
   * Atomically validates and redeems a single-use or multi-use invitation code
   * inside a serialized lock so concurrent requests cannot double-redeem.
   */
  public async redeemInviteCode(params: {
    code: string;
    ip: string;
    profileId: string;
    firebaseUid?: string;
    email?: string;
    displayName?: string;
    preRedeemHook?: () => Promise<void> | void;
  }): Promise<{
    ok: boolean;
    httpStatus: number;
    error?: string;
    retryAfterSeconds?: number;
    betaToken?: string;
    access?: BetaAccessStatusResult['access'];
    remainingUses?: number;
  }> {
    return this.withLock(async () => {
      const lockoutSec = this.getLockoutRemainingSeconds(params.ip);
      if (lockoutSec > 0) {
        return {
          ok: false,
          httpStatus: 429,
          retryAfterSeconds: lockoutSec,
          error: 'Too many failed redemption attempts. Please wait before trying again.',
        };
      }

      if (params.preRedeemHook) {
        await params.preRedeemHook();
      }

      const codeId = normalizeBetaCode(params.code);
      if (!isValidBetaCodeFormat(codeId)) {
        const locked = this.recordFailure(params.ip, params.code, 'invalid_format');
        return {
          ok: false,
          httpStatus: locked > 0 ? 429 : 400,
          ...(locked > 0 ? {retryAfterSeconds: locked} : {}),
          error:
            locked > 0
              ? 'Too many failed redemption attempts. Temporarily paused.'
              : 'Please enter a valid invitation code (e.g. ARIA-XXXX-XXXX).',
        };
      }

      const codeIndex = this.state.codes.findIndex((c) => c.codeId === codeId);
      if (codeIndex === -1) {
        const locked = this.recordFailure(params.ip, codeId, 'not_found');
        return {
          ok: false,
          httpStatus: locked > 0 ? 429 : 404,
          ...(locked > 0 ? {retryAfterSeconds: locked} : {}),
          error:
            locked > 0
              ? 'Too many failed redemption attempts. Temporarily paused.'
              : 'Invitation code not found or unavailable.',
        };
      }

      const code = this.state.codes[codeIndex];
      if (code.revoked) {
        const locked = this.recordFailure(params.ip, codeId, 'revoked');
        return {
          ok: false,
          httpStatus: locked > 0 ? 429 : 403,
          ...(locked > 0 ? {retryAfterSeconds: locked} : {}),
          error: 'This invitation code has been revoked.',
        };
      }

      if (Date.now() >= new Date(code.expiresAt).getTime()) {
        const locked = this.recordFailure(params.ip, codeId, 'expired');
        return {
          ok: false,
          httpStatus: locked > 0 ? 429 : 410,
          ...(locked > 0 ? {retryAfterSeconds: locked} : {}),
          error: 'This invitation code has expired.',
        };
      }

      const cleanProfileId = (params.profileId || 'default').trim().slice(0, 64) || 'default';
      const cleanUid =
        typeof params.firebaseUid === 'string' && params.firebaseUid.trim()
          ? params.firebaseUid.trim().slice(0, 128)
          : undefined;
      const accountKey = cleanUid ? `uid:${cleanUid}` : `profile:${cleanProfileId}`;

      const duplicate = this.state.redemptions.find(
        (r) => r.codeId === codeId && r.accountKey === accountKey
      );
      if (duplicate) {
        return {
          ok: false,
          httpStatus: 409,
          error: 'This account has already redeemed that invitation code.',
        };
      }

      if (code.usedCount >= code.maxUses) {
        const locked = this.recordFailure(params.ip, codeId, 'exhausted');
        return {
          ok: false,
          httpStatus: locked > 0 ? 429 : 409,
          ...(locked > 0 ? {retryAfterSeconds: locked} : {}),
          error: 'Invitation code has already been redeemed.',
        };
      }

      const nowIso = new Date().toISOString();
      const betaToken = `bta_${crypto.randomBytes(24).toString('hex')}`;
      const tokenHash = sha256Hex(betaToken);
      const accessId = `acc-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const redemptionId = `${codeId}_${accountKey}`;

      const cleanEmail =
        typeof params.email === 'string' && params.email.trim()
          ? params.email.trim().slice(0, 160)
          : undefined;
      const cleanDisplayName =
        typeof params.displayName === 'string' && params.displayName.trim()
          ? params.displayName.trim().slice(0, 80)
          : undefined;

      this.state.codes[codeIndex] = {
        ...code,
        usedCount: code.usedCount + 1,
        updatedAt: nowIso,
      };

      this.state.redemptions.unshift({
        redemptionId,
        codeId,
        accessId,
        accountKey,
        profileId: cleanProfileId,
        ...(cleanUid ? {firebaseUid: cleanUid} : {}),
        ...(cleanEmail ? {email: cleanEmail} : {}),
        ...(cleanDisplayName ? {displayName: cleanDisplayName} : {}),
        redeemedAt: nowIso,
      });

      const accessRecord: BetaUserAccessRecord = {
        accessId,
        accountKey,
        profileId: cleanProfileId,
        ...(cleanUid ? {firebaseUid: cleanUid} : {}),
        ...(cleanEmail ? {email: cleanEmail} : {}),
        ...(cleanDisplayName ? {displayName: cleanDisplayName} : {}),
        codeId,
        tokenHash,
        status: 'active',
        redeemedAt: nowIso,
        revokedAt: null,
      };
      this.state.accesses.unshift(accessRecord);

      this.clearFailureBucket(params.ip);
      this.saveState();

      return {
        ok: true,
        httpStatus: 200,
        betaToken,
        remainingUses: this.state.codes[codeIndex].maxUses - this.state.codes[codeIndex].usedCount,
        access: {
          accessId: accessRecord.accessId,
          codeId: accessRecord.codeId,
          accountKey: accessRecord.accountKey,
          profileId: accessRecord.profileId,
          firebaseUid: accessRecord.firebaseUid,
          email: accessRecord.email,
          displayName: accessRecord.displayName,
          status: accessRecord.status,
          redeemedAt: accessRecord.redeemedAt,
        },
      };
    });
  }

  public getAccessStatus(params: {
    betaToken?: string;
    firebaseUid?: string;
    profileId?: string;
  }): BetaAccessStatusResult {
    const cleanToken = (params.betaToken || '').trim();
    if (cleanToken) {
      const hash = sha256Hex(cleanToken);
      const record = this.state.accesses.find((a) => a.tokenHash === hash);
      if (!record) {
        return {
          inviteGateEnabled: this.state.inviteGateEnabled,
          authorized: false,
          reason: 'Beta access token is not recognized.',
        };
      }
      if (record.status === 'revoked') {
        return {
          inviteGateEnabled: this.state.inviteGateEnabled,
          authorized: false,
          reason: record.revokedReason || 'Your beta access has been revoked.',
          access: {
            accessId: record.accessId,
            codeId: record.codeId,
            accountKey: record.accountKey,
            profileId: record.profileId,
            firebaseUid: record.firebaseUid,
            email: record.email,
            displayName: record.displayName,
            status: record.status,
            redeemedAt: record.redeemedAt,
          },
        };
      }
      if (record.firebaseUid && params.firebaseUid !== record.firebaseUid) {
        return {
          inviteGateEnabled: this.state.inviteGateEnabled,
          authorized: false,
          reason: 'Sign in with your linked Google account to access this beta pass.',
          access: {
            accessId: record.accessId,
            codeId: record.codeId,
            accountKey: record.accountKey,
            profileId: record.profileId,
            firebaseUid: record.firebaseUid,
            email: record.email,
            displayName: record.displayName,
            status: record.status,
            redeemedAt: record.redeemedAt,
          },
        };
      }
      return {
        inviteGateEnabled: this.state.inviteGateEnabled,
        authorized: true,
        access: {
          accessId: record.accessId,
          codeId: record.codeId,
          accountKey: record.accountKey,
          profileId: record.profileId,
          firebaseUid: record.firebaseUid,
          email: record.email,
          displayName: record.displayName,
          status: record.status,
          redeemedAt: record.redeemedAt,
        },
      };
    }

    if (params.firebaseUid) {
      const key = `uid:${params.firebaseUid}`;
      const record = this.state.accesses.find((a) => a.accountKey === key && a.status === 'active');
      if (record) {
        return {
          inviteGateEnabled: this.state.inviteGateEnabled,
          authorized: true,
          access: {
            accessId: record.accessId,
            codeId: record.codeId,
            accountKey: record.accountKey,
            profileId: record.profileId,
            firebaseUid: record.firebaseUid,
            email: record.email,
            displayName: record.displayName,
            status: record.status,
            redeemedAt: record.redeemedAt,
          },
        };
      }
    }

    return {
      inviteGateEnabled: this.state.inviteGateEnabled,
      authorized: false,
    };
  }

  public async associateAccountWithAccess(params: {
    betaToken: string;
    profileId?: string;
    firebaseUid?: string;
    email?: string;
    displayName?: string;
  }): Promise<BetaAccessStatusResult['access'] | null> {
    return this.withLock(() => {
      const hash = sha256Hex(params.betaToken.trim());
      const idx = this.state.accesses.findIndex((a) => a.tokenHash === hash && a.status === 'active');
      if (idx === -1) return null;

      const current = this.state.accesses[idx];
      const nextUid =
        typeof params.firebaseUid === 'string' && params.firebaseUid.trim()
          ? params.firebaseUid.trim().slice(0, 128)
          : current.firebaseUid;
      const nextProfileId =
        typeof params.profileId === 'string' && params.profileId.trim()
          ? params.profileId.trim().slice(0, 64)
          : current.profileId;
      const nextAccountKey = nextUid ? `uid:${nextUid}` : `profile:${nextProfileId}`;
      const nextEmail =
        typeof params.email === 'string' && params.email.trim()
          ? params.email.trim().slice(0, 160)
          : current.email;
      const nextDisplayName =
        typeof params.displayName === 'string' && params.displayName.trim()
          ? params.displayName.trim().slice(0, 80)
          : current.displayName;

      const updated: BetaUserAccessRecord = {
        ...current,
        profileId: nextProfileId,
        accountKey: nextAccountKey,
        ...(nextUid ? {firebaseUid: nextUid} : {}),
        ...(nextEmail ? {email: nextEmail} : {}),
        ...(nextDisplayName ? {displayName: nextDisplayName} : {}),
      };
      this.state.accesses[idx] = updated;

      const redIdx = this.state.redemptions.findIndex((r) => r.accessId === current.accessId);
      if (redIdx !== -1) {
        this.state.redemptions[redIdx] = {
          ...this.state.redemptions[redIdx],
          profileId: nextProfileId,
          accountKey: nextAccountKey,
          ...(nextUid ? {firebaseUid: nextUid} : {}),
          ...(nextEmail ? {email: nextEmail} : {}),
          ...(nextDisplayName ? {displayName: nextDisplayName} : {}),
        };
      }

      this.saveState();
      return {
        accessId: updated.accessId,
        codeId: updated.codeId,
        accountKey: updated.accountKey,
        profileId: updated.profileId,
        firebaseUid: updated.firebaseUid,
        email: updated.email,
        displayName: updated.displayName,
        status: updated.status,
        redeemedAt: updated.redeemedAt,
      };
    });
  }

  public async revokeCode(codeIdRaw: string, revokeExistingUsers = false): Promise<BetaInviteCode | null> {
    return this.withLock(() => {
      const codeId = normalizeBetaCode(codeIdRaw);
      const idx = this.state.codes.findIndex((c) => c.codeId === codeId);
      if (idx === -1) return null;
      const nowIso = new Date().toISOString();
      this.state.codes[idx] = {
        ...this.state.codes[idx],
        revoked: true,
        revokedAt: nowIso,
        updatedAt: nowIso,
      };
      if (revokeExistingUsers) {
        this.state.accesses = this.state.accesses.map((a) =>
          a.codeId === codeId && a.status === 'active'
            ? {
                ...a,
                status: 'revoked',
                revokedAt: nowIso,
                revokedReason: 'Associated invitation code was revoked by an administrator.',
              }
            : a
        );
      }
      this.saveState();
      return this.state.codes[idx];
    });
  }

  public async revokeUserAccess(accessId: string, reason?: string): Promise<boolean> {
    return this.withLock(() => {
      const idx = this.state.accesses.findIndex((a) => a.accessId === accessId);
      if (idx === -1) return false;
      const nowIso = new Date().toISOString();
      this.state.accesses[idx] = {
        ...this.state.accesses[idx],
        status: 'revoked',
        revokedAt: nowIso,
        revokedReason:
          typeof reason === 'string' && reason.trim()
            ? reason.trim().slice(0, 160)
            : 'Access revoked by administrator.',
      };
      this.saveState();
      return true;
    });
  }

  public async restoreUserAccess(accessId: string): Promise<boolean> {
    return this.withLock(() => {
      const idx = this.state.accesses.findIndex((a) => a.accessId === accessId);
      if (idx === -1) return false;
      this.state.accesses[idx] = {
        ...this.state.accesses[idx],
        status: 'active',
        revokedAt: null,
        revokedReason: undefined,
      };
      this.saveState();
      return true;
    });
  }

  public listAdminOverview(): {
    inviteGateEnabled: boolean;
    codes: BetaInviteCode[];
    users: Array<Omit<BetaUserAccessRecord, 'tokenHash'>>;
    analytics: BetaAnalyticsSummary;
  } {
    const now = Date.now();
    let activeCodes = 0;
    let exhaustedCodes = 0;
    let expiredCodes = 0;
    let revokedCodes = 0;
    let totalSeats = 0;
    let redeemedSeats = 0;
    let remainingActiveSeats = 0;

    for (const c of this.state.codes) {
      totalSeats += c.maxUses;
      redeemedSeats += c.usedCount;
      const expired = now >= new Date(c.expiresAt).getTime();
      if (c.revoked) {
        revokedCodes += 1;
      } else if (expired) {
        expiredCodes += 1;
      } else if (c.usedCount >= c.maxUses) {
        exhaustedCodes += 1;
      } else {
        activeCodes += 1;
        remainingActiveSeats += c.maxUses - c.usedCount;
      }
    }

    const activeUsers = this.state.accesses.filter((a) => a.status === 'active').length;
    const revokedUsers = this.state.accesses.filter((a) => a.status === 'revoked').length;
    const activeLockouts = Array.from(this.failureBuckets.values()).filter(
      (b) => b.lockedUntil > now
    ).length;

    const totalAttempts = this.state.redemptions.length + this.state.totalFailedAttempts;
    const conversionRatePercent =
      totalAttempts > 0 ? Math.round((this.state.redemptions.length / totalAttempts) * 100) : 0;

    return {
      inviteGateEnabled: this.state.inviteGateEnabled,
      codes: this.state.codes,
      users: this.state.accesses.map(({tokenHash: _omit, ...safe}) => safe),
      analytics: {
        inviteGateEnabled: this.state.inviteGateEnabled,
        totalCodes: this.state.codes.length,
        activeCodes,
        exhaustedCodes,
        expiredCodes,
        revokedCodes,
        totalSeats,
        redeemedSeats,
        remainingActiveSeats,
        totalRegisteredUsers: this.state.accesses.length,
        activeUsers,
        revokedUsers,
        totalFailedAttempts: this.state.totalFailedAttempts,
        activeLockouts,
        conversionRatePercent,
        recentRedemptions: this.state.redemptions.slice(0, 20),
        recentFailures: this.state.failures.slice(0, 20),
      },
    };
  }
}
