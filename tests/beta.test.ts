import fs from 'fs';
import http from 'http';
import type {AddressInfo} from 'net';
import os from 'os';
import path from 'path';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {
  BetaInviteService,
  generateInviteCodeString,
  isValidBetaCodeFormat,
  maskCodeHint,
} from '../server/betaInvites';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-beta-test-'));
const httpStorePath = path.join(tempDir, 'http-beta-invites.json');

let server: http.Server;
let baseUrl = '';
let adminToken = '';

async function httpJson<T = Record<string, unknown>>(
  pathname: string,
  options?: RequestInit
): Promise<{status: number; headers: Headers; data: T}> {
  const headers = new Headers(options?.headers);
  if (!headers.has('X-Aria-Client')) {
    headers.set('X-Aria-Client', '1');
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers,
  });
  const data = (await res.json()) as T;
  return {status: res.status, headers: res.headers, data};
}

beforeAll(async () => {
  process.env.BETA_STORE_PATH = httpStorePath;
  const serverModule = await import('../server');
  server = http.createServer(serverModule.app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
  fs.rmSync(tempDir, {recursive: true, force: true});
});

describe('BETA-001 & BETA-003: Atomic Invite Generation & Concurrency Control', () => {
  it('generates cryptographically formatted ARIA-XXXX-XXXX invite codes and masks hints', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 25; i += 1) {
      const code = generateInviteCodeString();
      expect(code).toMatch(/^ARIA-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      expect(isValidBetaCodeFormat(code)).toBe(true);
      seen.add(code);
    }
    expect(seen.size).toBe(25);
    expect(maskCodeHint('ARIA-ABCD-1234')).toBe('ARIA****34');
  });

  it('guarantees atomic single-use redemption under overlapping async race conditions', async () => {
    const unitStore = path.join(tempDir, 'unit-concurrency.json');
    const svc = new BetaInviteService(unitStore);
    const created = await svc.createInviteCode({
      label: 'Single-Seat VIP',
      maxUses: 1,
      expiresInDays: 7,
    });

    const attempts = Array.from({length: 10}, (_, idx) =>
      svc.redeemInviteCode({
        code: created.codeId,
        ip: `10.0.0.${idx + 1}`,
        profileId: `profile-${idx + 1}`,
        displayName: `Tester ${idx + 1}`,
        preRedeemHook: () => new Promise((r) => setTimeout(r, 15)),
      })
    );

    const results = await Promise.all(attempts);
    const successes = results.filter((r) => r.ok);
    const conflicts = results.filter((r) => !r.ok && r.httpStatus === 409);

    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(9);

    const overview = svc.listAdminOverview();
    const record = overview.codes.find((c) => c.codeId === created.codeId);
    expect(record?.usedCount).toBe(1);
    expect(overview.analytics.redeemedSeats).toBe(1);
  });

  it('prevents the same account or profile from double-redeeming a multi-use code', async () => {
    const unitStore = path.join(tempDir, 'unit-dup-account.json');
    const svc = new BetaInviteService(unitStore);
    const cohort = await svc.createInviteCode({
      codeId: 'COHORT-MULTI-5',
      maxUses: 5,
      expiresInDays: 14,
    });

    const first = await svc.redeemInviteCode({
      code: cohort.codeId,
      ip: '192.168.1.10',
      profileId: 'same-profile',
      firebaseUid: 'uid-alice',
    });
    expect(first.ok).toBe(true);

    const second = await svc.redeemInviteCode({
      code: cohort.codeId,
      ip: '192.168.1.11',
      profileId: 'same-profile',
      firebaseUid: 'uid-alice',
    });
    expect(second.ok).toBe(false);
    expect(second.httpStatus).toBe(409);

    await svc.setInviteGateEnabled(true);

    // When signed out (no firebaseUid), Google-linked betaToken must deny access
    const signedOutCheck = svc.getAccessStatus({
      betaToken: first.betaToken,
      profileId: 'same-profile',
    });
    expect(signedOutCheck.authorized).toBe(false);

    // Wrong user UID must also be denied
    const wrongUserCheck = svc.getAccessStatus({
      betaToken: first.betaToken,
      firebaseUid: 'uid-bob',
      profileId: 'same-profile',
    });
    expect(wrongUserCheck.authorized).toBe(false);

    // Signing back in with the same Google UID restores access immediately
    const signedBackInCheck = svc.getAccessStatus({
      betaToken: first.betaToken,
      firebaseUid: 'uid-alice',
      profileId: 'same-profile',
    });
    expect(signedBackInCheck.authorized).toBe(true);
  });
});

describe('BETA-004 & BETA-009: Expiration & Brute-Force Protection', () => {
  it('rejects expired codes with 410 and triggers IP lockout after 5 consecutive failures', async () => {
    const unitStore = path.join(tempDir, 'unit-expire-lockout.json');
    const svc = new BetaInviteService(unitStore);

    const expired = await svc.createInviteCode({
      codeId: 'ARIA-PAST-0001',
      maxUses: 2,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });

    const valRes = await svc.validateInviteCode({code: expired.codeId, ip: '203.0.113.10'});
    expect(valRes.valid).toBe(false);
    expect(valRes.status).toBe('expired');

    const redeemExpired = await svc.redeemInviteCode({
      code: expired.codeId,
      ip: '203.0.113.11',
      profileId: 'p-exp',
    });
    expect(redeemExpired.ok).toBe(false);
    expect(redeemExpired.httpStatus).toBe(410);

    // Trigger 5 consecutive failures from the same IP
    const attackerIp = '203.0.113.77';
    for (let i = 0; i < 4; i += 1) {
      const attempt = await svc.validateInviteCode({code: `FAKE-CODE-${i}`, ip: attackerIp});
      expect(attempt.valid).toBe(false);
      expect(attempt.status).toBe('invalid');
    }

    const fifth = await svc.validateInviteCode({code: 'FAKE-CODE-4', ip: attackerIp});
    expect(fifth.valid).toBe(false);
    expect(fifth.status).toBe('locked');
    expect(fifth.retryAfterSeconds).toBeGreaterThan(0);

    const sixthRedeem = await svc.redeemInviteCode({
      code: 'ANY-VALID-TRY',
      ip: attackerIp,
      profileId: 'p-blocked',
    });
    expect(sixthRedeem.ok).toBe(false);
    expect(sixthRedeem.httpStatus).toBe(429);

    const overview = svc.listAdminOverview();
    expect(overview.analytics.activeLockouts).toBeGreaterThanOrEqual(1);
    expect(overview.analytics.totalFailedAttempts).toBeGreaterThanOrEqual(6);
  });
});

describe('BETA-001 through BETA-010: HTTP API End-to-End Flow', () => {
  it('claims admin passcode once, authenticates, enforces invite gate, and issues codes', async () => {
    const initialStatus = await httpJson<{
      inviteGateEnabled: boolean;
      authorized: boolean;
      adminAuth: {needsClaim: boolean};
    }>('/api/beta/status?profileId=default');
    expect(initialStatus.status).toBe(200);
    expect(initialStatus.data.inviteGateEnabled).toBe(false);
    expect(initialStatus.data.authorized).toBe(true);
    expect(initialStatus.data.adminAuth.needsClaim).toBe(true);

    // Unauthenticated overview must fail with 401
    const unauthOverview = await httpJson('/api/beta/admin/overview');
    expect(unauthOverview.status).toBe(401);

    // First-run passcode claim
    const claimRes = await httpJson<{ok: boolean; adminToken: string}>('/api/beta/admin/claim', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({passcode: 'aria-beta-master-key'}),
    });
    expect(claimRes.status).toBe(200);
    expect(claimRes.data.ok).toBe(true);
    expect(claimRes.data.adminToken).toBeTruthy();

    // Second claim must be blocked
    const secondClaim = await httpJson('/api/beta/admin/claim', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({passcode: 'another-passcode-123'}),
    });
    expect(secondClaim.status).toBe(400);

    // Admin login with passcode
    const loginRes = await httpJson<{ok: boolean; adminToken: string}>('/api/beta/admin/login', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({passcode: 'aria-beta-master-key'}),
    });
    expect(loginRes.status).toBe(200);
    adminToken = loginRes.data.adminToken;

    // Enable invite gate
    const gateRes = await httpJson<{ok: boolean; inviteGateEnabled: boolean}>(
      '/api/beta/admin/gate',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Aria-Admin-Token': adminToken,
        },
        body: JSON.stringify({enabled: true}),
      }
    );
    expect(gateRes.status).toBe(200);
    expect(gateRes.data.inviteGateEnabled).toBe(true);

    // Gated user without token is now unauthorized
    const gatedStatus = await httpJson<{inviteGateEnabled: boolean; authorized: boolean}>(
      '/api/beta/status?profileId=guest-1'
    );
    expect(gatedStatus.data.inviteGateEnabled).toBe(true);
    expect(gatedStatus.data.authorized).toBe(false);
  });

  it('validates and atomically redeems a single-use invite over concurrent HTTP requests', async () => {
    const createRes = await httpJson<{ok: boolean; code: {codeId: string; maxUses: number}}>(
      '/api/beta/admin/codes',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Aria-Admin-Token': adminToken,
        },
        body: JSON.stringify({
          label: 'HTTP Race Test',
          maxUses: 1,
          expiresInDays: 10,
        }),
      }
    );
    expect(createRes.status).toBe(201);
    const codeId = createRes.data.code.codeId;

    // Validate code before redemption
    const valRes = await httpJson<{valid: boolean; code?: {remainingUses: number}}>(
      '/api/beta/validate',
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({code: codeId}),
      }
    );
    expect(valRes.status).toBe(200);
    expect(valRes.data.valid).toBe(true);
    expect(valRes.data.code?.remainingUses).toBe(1);

    // Fire 5 parallel HTTP redeem requests simultaneously from the same test client
    const race = await Promise.all(
      Array.from({length: 5}, (_, i) =>
        httpJson<{ok: boolean; betaToken?: string; access?: {accessId: string; codeId: string}}>(
          '/api/beta/redeem',
          {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              code: codeId,
              profileId: `race-user-${i}`,
              displayName: `Race User ${i}`,
            }),
          }
        )
      )
    );

    const winners = race.filter((r) => r.status === 200 && r.data.ok);
    const losers = race.filter((r) => r.status === 409 && !r.data.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(4);

    const winnerToken = winners[0].data.betaToken!;
    const winnerProfileId = `race-user-${race.indexOf(winners[0])}`;

    // Verify status is now authorized for the winning token + profile
    const authStatus = await httpJson<{authorized: boolean; access?: {accessId: string}}>(
      `/api/beta/status?profileId=${encodeURIComponent(winnerProfileId)}`,
      {
        headers: {'X-Aria-Beta-Token': winnerToken},
      }
    );
    expect(authStatus.status).toBe(200);
    expect(authStatus.data.authorized).toBe(true);

    // Associate updated profile / display name
    const assocRes = await httpJson<{ok: boolean; access: {profileId: string; displayName: string}}>(
      '/api/beta/associate',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Aria-Beta-Token': winnerToken,
        },
        body: JSON.stringify({
          profileId: 'linked-main-profile',
          displayName: 'Alice Beta',
        }),
      }
    );
    expect(assocRes.status).toBe(200);
    expect(assocRes.data.access.profileId).toBe('linked-main-profile');
    expect(assocRes.data.access.displayName).toBe('Alice Beta');

    // Reject forged/unverified Firebase ID token
    const forgedFirebaseRedeem = await httpJson('/api/beta/redeem', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        code: codeId,
        profileId: 'forged-user',
        firebaseIdToken: 'header.payload.forgedsig',
      }),
    });
    expect(forgedFirebaseRedeem.status).toBe(401);
  });

  it('supports multi-seat cohort concurrency, analytics reporting, revocation, and restoration', async () => {
    const cohortRes = await httpJson<{ok: boolean; code: {codeId: string}}>(
      '/api/beta/admin/codes',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Aria-Admin-Token': adminToken,
        },
        body: JSON.stringify({
          codeId: 'COHORT-THREE',
          label: '3-Seat Cohort',
          maxUses: 3,
          expiresInDays: 30,
        }),
      }
    );
    expect(cohortRes.status).toBe(201);

    const cohortRace = await Promise.all(
      Array.from({length: 6}, (_, idx) =>
        httpJson<{ok: boolean; betaToken?: string; access?: {accessId: string}}>(
          '/api/beta/redeem',
          {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              code: 'COHORT-THREE',
              profileId: `cohort-member-${idx}`,
              displayName: `Cohort Member ${idx}`,
            }),
          }
        )
      )
    );

    const cohortWinners = cohortRace.filter((r) => r.status === 200);
    const cohortConflicts = cohortRace.filter((r) => r.status === 409);
    expect(cohortWinners).toHaveLength(3);
    expect(cohortConflicts).toHaveLength(3);

    // Check analytics & management overview
    const overviewRes = await httpJson<{
      inviteGateEnabled: boolean;
      codes: Array<{codeId: string; usedCount: number}>;
      users: Array<{accessId: string; status: string}>;
      analytics: {
        totalCodes: number;
        totalSeats: number;
        redeemedSeats: number;
        activeUsers: number;
        totalFailedAttempts: number;
        conversionRatePercent: number;
      };
    }>('/api/beta/admin/overview', {
      headers: {'X-Aria-Admin-Token': adminToken},
    });
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.data.analytics.totalSeats).toBe(4);
    expect(overviewRes.data.analytics.redeemedSeats).toBe(4);
    expect(overviewRes.data.analytics.activeUsers).toBe(4);
    expect(overviewRes.data.analytics.totalFailedAttempts).toBe(7);
    expect(overviewRes.data.analytics.conversionRatePercent).toBeGreaterThan(0);

    // Revoke one user's access -> immediately loses authorization
    const targetToken = cohortWinners[0].data.betaToken!;
    const targetAccessId = cohortWinners[0].data.access!.accessId;
    const revokeUser = await httpJson<{ok: boolean}>(
      `/api/beta/admin/access/${encodeURIComponent(targetAccessId)}/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Aria-Admin-Token': adminToken,
        },
        body: JSON.stringify({reason: 'Beta testing ended'}),
      }
    );
    expect(revokeUser.status).toBe(200);

    const afterRevokeStatus = await httpJson<{authorized: boolean; reason?: string}>(
      '/api/beta/status?profileId=any',
      {
        headers: {'X-Aria-Beta-Token': targetToken},
      }
    );
    expect(afterRevokeStatus.data.authorized).toBe(false);
    expect(afterRevokeStatus.data.reason).toBe('Beta testing ended');

    // Restore user's access -> regains authorization
    const restoreUser = await httpJson<{ok: boolean}>(
      `/api/beta/admin/access/${encodeURIComponent(targetAccessId)}/restore`,
      {
        method: 'POST',
        headers: {'X-Aria-Admin-Token': adminToken},
      }
    );
    expect(restoreUser.status).toBe(200);

    const afterRestoreStatus = await httpJson<{authorized: boolean}>(
      '/api/beta/status?profileId=any',
      {
        headers: {'X-Aria-Beta-Token': targetToken},
      }
    );
    expect(afterRestoreStatus.data.authorized).toBe(true);

    // Create a fresh code and revoke it cleanly
    const freshRes = await httpJson<{ok: boolean; code: {codeId: string}}>(
      '/api/beta/admin/codes',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Aria-Admin-Token': adminToken,
        },
        body: JSON.stringify({codeId: 'REVOKE-ME-NOW', maxUses: 2, expiresInDays: 5}),
      }
    );
    expect(freshRes.status).toBe(201);

    const revokeCodeRes = await httpJson<{ok: boolean; code: {revoked: boolean}}>(
      '/api/beta/admin/codes/REVOKE-ME-NOW/revoke',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Aria-Admin-Token': adminToken,
        },
        body: JSON.stringify({revokeExistingUsers: false}),
      }
    );
    expect(revokeCodeRes.status).toBe(200);
    expect(revokeCodeRes.data.code.revoked).toBe(true);

    const tryRevoked = await httpJson('/api/beta/redeem', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({code: 'REVOKE-ME-NOW', profileId: 'late-comer'}),
    });
    expect(tryRevoked.status).toBe(403);
  });

  it('returns HTTP 429 with Retry-After after repeated failed HTTP redemption attempts', async () => {
    let lockedRes: {status: number; headers: Headers} | null = null;
    for (let i = 0; i < 6; i += 1) {
      const res = await httpJson('/api/beta/redeem', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({code: `BAD-TRY-${i}`, profileId: 'lockout-check'}),
      });
      if (res.status === 429) {
        lockedRes = res;
        break;
      }
    }
    expect(lockedRes).not.toBeNull();
    expect(lockedRes?.status).toBe(429);
    expect(Number(lockedRes?.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});
