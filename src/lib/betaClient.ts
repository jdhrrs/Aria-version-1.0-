import type {
  BetaAnalyticsSummary,
  BetaInviteCode,
  BetaStatusResponse,
  BetaUserAccess,
} from '../types';
import {apiFetch} from './apiClient';

export interface StoredBetaReceipt {
  betaToken: string;
  access: BetaUserAccess;
}

export async function fetchBetaStatus(params: {
  betaToken?: string;
  firebaseIdToken?: string;
  profileId: string;
}): Promise<BetaStatusResponse> {
  const headers: Record<string, string> = {};
  if (params.betaToken) headers['X-Aria-Beta-Token'] = params.betaToken;
  if (params.firebaseIdToken) headers['X-Firebase-Id-Token'] = params.firebaseIdToken;

  const res = await apiFetch(`/api/beta/status?profileId=${encodeURIComponent(params.profileId)}`, {
    headers,
  });
  if (!res.ok) {
    throw new Error('Unable to check beta access status.');
  }
  return (await res.json()) as BetaStatusResponse;
}

export async function validateBetaCode(code: string): Promise<{
  valid: boolean;
  status: string;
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
  const res = await apiFetch('/api/beta/validate', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({code}),
  });
  return (await res.json()) as {
    valid: boolean;
    status: string;
    message: string;
    retryAfterSeconds?: number;
    code?: {
      codeId: string;
      label: string;
      remainingUses: number;
      maxUses: number;
      expiresAt: string;
    };
  };
}

export async function redeemBetaCode(params: {
  code: string;
  profileId: string;
  displayName?: string;
  firebaseIdToken?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  betaToken?: string;
  access?: BetaUserAccess;
  remainingUses?: number;
}> {
  const res = await apiFetch('/api/beta/redeem', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(params),
  });
  return (await res.json()) as {
    ok: boolean;
    error?: string;
    betaToken?: string;
    access?: BetaUserAccess;
    remainingUses?: number;
  };
}

export async function associateBetaAccount(params: {
  betaToken: string;
  profileId: string;
  displayName?: string;
  firebaseIdToken?: string;
}): Promise<{ok: boolean; access?: BetaUserAccess; error?: string}> {
  const res = await apiFetch('/api/beta/associate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Aria-Beta-Token': params.betaToken,
    },
    body: JSON.stringify(params),
  });
  return (await res.json()) as {ok: boolean; access?: BetaUserAccess; error?: string};
}

export async function claimBetaAdminPasscode(passcode: string): Promise<{
  ok: boolean;
  adminToken?: string;
  expiresAt?: string;
  error?: string;
}> {
  const res = await apiFetch('/api/beta/admin/claim', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({passcode}),
  });
  return (await res.json()) as {
    ok: boolean;
    adminToken?: string;
    expiresAt?: string;
    error?: string;
  };
}

export async function loginBetaAdmin(params: {
  passcode?: string;
  firebaseIdToken?: string;
}): Promise<{
  ok: boolean;
  adminToken?: string;
  expiresAt?: string;
  email?: string;
  error?: string;
}> {
  const res = await apiFetch('/api/beta/admin/login', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(params),
  });
  return (await res.json()) as {
    ok: boolean;
    adminToken?: string;
    expiresAt?: string;
    email?: string;
    error?: string;
  };
}

export async function fetchBetaAdminOverview(adminToken: string): Promise<{
  inviteGateEnabled: boolean;
  codes: BetaInviteCode[];
  users: BetaUserAccess[];
  analytics: BetaAnalyticsSummary;
}> {
  const res = await apiFetch('/api/beta/admin/overview', {
    headers: {'X-Aria-Admin-Token': adminToken},
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as {error?: string};
    throw new Error(err.error || 'Unable to load beta overview.');
  }
  return (await res.json()) as {
    inviteGateEnabled: boolean;
    codes: BetaInviteCode[];
    users: BetaUserAccess[];
    analytics: BetaAnalyticsSummary;
  };
}

export async function setBetaInviteGate(
  adminToken: string,
  enabled: boolean
): Promise<{ok: boolean; inviteGateEnabled: boolean}> {
  const res = await apiFetch('/api/beta/admin/gate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Aria-Admin-Token': adminToken,
    },
    body: JSON.stringify({enabled}),
  });
  if (!res.ok) {
    throw new Error('Could not update invite gate setting.');
  }
  return (await res.json()) as {ok: boolean; inviteGateEnabled: boolean};
}

export async function createBetaInviteCode(
  adminToken: string,
  payload: {
    codeId?: string;
    label?: string;
    note?: string;
    maxUses: number;
    expiresInDays: number;
  }
): Promise<{ok: boolean; code?: BetaInviteCode; error?: string}> {
  const res = await apiFetch('/api/beta/admin/codes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Aria-Admin-Token': adminToken,
    },
    body: JSON.stringify(payload),
  });
  return (await res.json()) as {ok: boolean; code?: BetaInviteCode; error?: string};
}

export async function revokeBetaInviteCode(
  adminToken: string,
  codeId: string,
  revokeExistingUsers = false
): Promise<{ok: boolean; code?: BetaInviteCode; error?: string}> {
  const res = await apiFetch(`/api/beta/admin/codes/${encodeURIComponent(codeId)}/revoke`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Aria-Admin-Token': adminToken,
    },
    body: JSON.stringify({revokeExistingUsers}),
  });
  return (await res.json()) as {ok: boolean; code?: BetaInviteCode; error?: string};
}

export async function revokeBetaUserAccess(
  adminToken: string,
  accessId: string,
  reason?: string
): Promise<{ok: boolean; error?: string}> {
  const res = await apiFetch(`/api/beta/admin/access/${encodeURIComponent(accessId)}/revoke`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Aria-Admin-Token': adminToken,
    },
    body: JSON.stringify({reason}),
  });
  return (await res.json()) as {ok: boolean; error?: string};
}

export async function restoreBetaUserAccess(
  adminToken: string,
  accessId: string
): Promise<{ok: boolean; error?: string}> {
  const res = await apiFetch(`/api/beta/admin/access/${encodeURIComponent(accessId)}/restore`, {
    method: 'POST',
    headers: {'X-Aria-Admin-Token': adminToken},
  });
  return (await res.json()) as {ok: boolean; error?: string};
}
