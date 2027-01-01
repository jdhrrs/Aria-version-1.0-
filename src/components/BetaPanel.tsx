import {FormEvent, useCallback, useEffect, useMemo, useState} from 'react';
import type {User} from 'firebase/auth';
import {
  AlertTriangle,
  Ban,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Link2,
  Lock,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Ticket,
  Unlock,
  UserCheck,
  Users,
} from 'lucide-react';
import type {
  AvatarMode,
  BetaAnalyticsSummary,
  BetaInviteCode,
  BetaStatusResponse,
  BetaUserAccess,
} from '../types';
import {
  associateBetaAccount,
  claimBetaAdminPasscode,
  createBetaInviteCode,
  fetchBetaAdminOverview,
  loginBetaAdmin,
  redeemBetaCode,
  restoreBetaUserAccess,
  revokeBetaInviteCode,
  revokeBetaUserAccess,
  setBetaInviteGate,
  validateBetaCode,
  type StoredBetaReceipt,
} from '../lib/betaClient';
import {
  redeemInviteInFirestoreTransaction,
  revokeInviteCodeInFirestore,
  signInWithGooglePopup,
  signOutFirebase,
  syncInviteCodeToFirestore,
  updateFirestoreUserDisplayName,
  verifyCrossUserAccessDenied,
  verifyOwnFirestoreOwnership,
  type FirestoreUserProfile,
} from '../lib/firebaseBeta';

interface BetaPanelProps {
  companionName: string;
  activeProfileId: string;
  activeProfileLabel: string;
  avatarMode: AvatarMode;
  authReady: boolean;
  firebaseUser: User | null;
  firebaseIdToken: string | null;
  firestoreProfile: FirestoreUserProfile | null;
  betaReceipt: StoredBetaReceipt | null;
  betaStatus: BetaStatusResponse | null;
  adminToken: string | null;
  initialInviteCode?: string;
  gateMode?: boolean;
  onSaveReceipt: (receipt: StoredBetaReceipt | null) => void;
  onSetAdminToken: (token: string | null) => void;
  onUpdateFirestoreProfile: (profile: FirestoreUserProfile | null) => void;
  onRefreshStatus: () => Promise<void>;
  onDismissGate?: () => void;
}

function getCodeStatus(code: BetaInviteCode): {
  label: 'Active' | 'Used' | 'Expired' | 'Revoked';
  tone: string;
} {
  if (code.revoked) {
    return {
      label: 'Revoked',
      tone: 'border-rose-400/30 bg-rose-500/10 text-rose-200',
    };
  }
  if (new Date(code.expiresAt).getTime() <= Date.now()) {
    return {
      label: 'Expired',
      tone: 'border-amber-400/30 bg-amber-500/10 text-amber-200',
    };
  }
  if (code.usedCount >= code.maxUses) {
    return {
      label: 'Used',
      tone: 'border-white/15 bg-white/[0.06] text-[#9da3b0]',
    };
  }
  return {
    label: 'Active',
    tone: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200',
  };
}

function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function BetaPanel({
  companionName,
  activeProfileId,
  activeProfileLabel,
  avatarMode,
  authReady,
  firebaseUser,
  firebaseIdToken,
  firestoreProfile,
  betaReceipt,
  betaStatus,
  adminToken,
  initialInviteCode = '',
  gateMode = false,
  onSaveReceipt,
  onSetAdminToken,
  onUpdateFirestoreProfile,
  onRefreshStatus,
  onDismissGate,
}: BetaPanelProps) {
  const [inviteInput, setInviteInput] = useState(initialInviteCode);
  const [displayNameInput, setDisplayNameInput] = useState(
    () => firestoreProfile?.displayName || firebaseUser?.displayName || ''
  );
  const [savingCloudName, setSavingCloudName] = useState(false);
  const [ownershipOpen, setOwnershipOpen] = useState(false);
  const [ownershipBusy, setOwnershipBusy] = useState(false);
  const [ownershipCheckResult, setOwnershipCheckResult] = useState<{
    ownCheck?: string;
    crossUserCheck?: string;
    ok: boolean;
  } | null>(null);
  const [checkingCode, setCheckingCode] = useState(false);
  const [redeeming, setRedeeming] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [associating, setAssociating] = useState(false);
  const [validationResult, setValidationResult] = useState<{
    valid: boolean;
    message: string;
    remainingUses?: number;
    maxUses?: number;
    expiresAt?: string;
    label?: string;
  } | null>(null);
  const [redeemFeedback, setRedeemFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Admin unlock state
  const [adminAuthExpanded, setAdminAuthExpanded] = useState(!gateMode);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [adminAuthBusy, setAdminAuthBusy] = useState(false);
  const [adminAuthError, setAdminAuthError] = useState<string | null>(null);

  // Admin dashboard state
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [inviteGateEnabled, setInviteGateEnabled] = useState<boolean>(
    Boolean(betaStatus?.inviteGateEnabled)
  );
  const [codes, setCodes] = useState<BetaInviteCode[]>([]);
  const [users, setUsers] = useState<BetaUserAccess[]>([]);
  const [analytics, setAnalytics] = useState<BetaAnalyticsSummary | null>(null);

  // New invite generator form
  const [newLabel, setNewLabel] = useState('Private Beta Tester');
  const [newCustomCode, setNewCustomCode] = useState('');
  const [newMaxUses, setNewMaxUses] = useState(1);
  const [newExpiresDays, setNewExpiresDays] = useState(14);
  const [creatingCode, setCreatingCode] = useState(false);
  const [createCodeMsg, setCreateCodeMsg] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [revokeUsersOnCodeRevoke, setRevokeUsersOnCodeRevoke] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [adminSubTab, setAdminSubTab] = useState<'codes' | 'users' | 'analytics'>('codes');

  useEffect(() => {
    if (initialInviteCode && !inviteInput) {
      setInviteInput(initialInviteCode);
    }
  }, [initialInviteCode, inviteInput]);

  useEffect(() => {
    if (firestoreProfile?.displayName) {
      setDisplayNameInput(firestoreProfile.displayName);
    } else if (firebaseUser?.displayName && !displayNameInput) {
      setDisplayNameInput(firebaseUser.displayName);
    }
  }, [firestoreProfile?.displayName, firebaseUser?.displayName]);

  useEffect(() => {
    if (betaStatus) {
      setInviteGateEnabled(betaStatus.inviteGateEnabled);
    }
  }, [betaStatus]);

  const effectiveAdminCredential = useMemo(() => {
    if (adminToken) return adminToken;
    if (betaStatus?.isAdminUser && firebaseIdToken) return firebaseIdToken;
    return null;
  }, [adminToken, betaStatus?.isAdminUser, firebaseIdToken]);

  const loadAdminOverview = useCallback(async () => {
    if (!effectiveAdminCredential) return;
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const data = await fetchBetaAdminOverview(effectiveAdminCredential);
      setInviteGateEnabled(data.inviteGateEnabled);
      setCodes(data.codes);
      setUsers(data.users);
      setAnalytics(data.analytics);
    } catch (err) {
      setOverviewError(
        err instanceof Error ? err.message : 'Unable to load beta overview.'
      );
    } finally {
      setOverviewLoading(false);
    }
  }, [effectiveAdminCredential]);

  useEffect(() => {
    if (effectiveAdminCredential) {
      void loadAdminOverview();
    }
  }, [effectiveAdminCredential, loadAdminOverview]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      window.setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      setCopiedId(null);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthBusy(true);
    setRedeemFeedback(null);
    try {
      const user = await signInWithGooglePopup();
      const freshIdToken = await user.getIdToken();
      if (betaReceipt?.betaToken) {
        const assoc = await associateBetaAccount({
          betaToken: betaReceipt.betaToken,
          profileId: activeProfileId,
          displayName: displayNameInput.trim() || user.displayName || undefined,
          firebaseIdToken: freshIdToken,
        });
        if (assoc.ok && assoc.access) {
          onSaveReceipt({
            betaToken: betaReceipt.betaToken,
            access: assoc.access,
          });
        }
      }
      await onRefreshStatus();
    } catch (err) {
      setRedeemFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not complete Google sign-in.',
      });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleSignOut = async () => {
    setAuthBusy(true);
    setOwnershipCheckResult(null);
    try {
      await signOutFirebase();
      onSetAdminToken(null);
      onUpdateFirestoreProfile(null);
      setCodes([]);
      setUsers([]);
      setAnalytics(null);
      await onRefreshStatus();
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSaveCloudDisplayName = async () => {
    if (!firebaseUser) return;
    setSavingCloudName(true);
    setRedeemFeedback(null);
    try {
      const updated = await updateFirestoreUserDisplayName(
        firebaseUser,
        displayNameInput || firebaseUser.displayName || 'Aria Member',
        avatarMode
      );
      onUpdateFirestoreProfile(updated);
      setRedeemFeedback({
        type: 'success',
        text: `Saved cloud profile "${updated.displayName}" for UID ${updated.uid}.`,
      });
    } catch (err) {
      setRedeemFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save Firestore profile.',
      });
    } finally {
      setSavingCloudName(false);
    }
  };

  const handleRunOwnershipCheck = async () => {
    setOwnershipBusy(true);
    setOwnershipCheckResult(null);
    try {
      const crossUser = await verifyCrossUserAccessDenied('sprint1-unauthorized-uid-check');
      if (!firebaseUser) {
        setOwnershipCheckResult({
          ownCheck: 'Signed out: Firestore private user read denied as expected.',
          crossUserCheck: crossUser.message,
          ok: crossUser.deniedAsExpected,
        });
        return;
      }

      const own = await verifyOwnFirestoreOwnership(firebaseUser, avatarMode);
      setOwnershipCheckResult({
        ownCheck: own.ok
          ? `Own read & write succeeded for /users/${own.uid} (private contact match: ${
              own.privateEmailMatched ? 'yes' : 'no'
            }).`
          : 'Own profile ownership check did not match.',
        crossUserCheck: crossUser.message,
        ok: own.ok && crossUser.deniedAsExpected,
      });
    } catch (err) {
      setOwnershipCheckResult({
        ownCheck: err instanceof Error ? err.message : 'Ownership check failed.',
        ok: false,
      });
    } finally {
      setOwnershipBusy(false);
    }
  };

  const handleLinkCurrentAccount = async () => {
    if (!betaReceipt?.betaToken) return;
    setAssociating(true);
    setRedeemFeedback(null);
    try {
      const freshToken = firebaseUser ? await firebaseUser.getIdToken() : firebaseIdToken || undefined;
      const res = await associateBetaAccount({
        betaToken: betaReceipt.betaToken,
        profileId: activeProfileId,
        displayName: displayNameInput.trim() || firebaseUser?.displayName || undefined,
        firebaseIdToken: freshToken,
      });
      if (!res.ok || !res.access) {
        setRedeemFeedback({
          type: 'error',
          text: res.error || 'Could not update profile association.',
        });
        return;
      }
      onSaveReceipt({
        betaToken: betaReceipt.betaToken,
        access: res.access,
      });
      setRedeemFeedback({
        type: 'success',
        text: `Linked pass ${res.access.codeId} to profile "${activeProfileLabel}".`,
      });
      await onRefreshStatus();
    } catch (err) {
      setRedeemFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to link account right now.',
      });
    } finally {
      setAssociating(false);
    }
  };

  const handleCheckCode = async () => {
    const clean = inviteInput.trim();
    if (!clean) {
      setValidationResult({valid: false, message: 'Enter an invitation code first.'});
      return;
    }
    setCheckingCode(true);
    setRedeemFeedback(null);
    try {
      const res = await validateBetaCode(clean);
      setValidationResult({
        valid: res.valid,
        message: res.message,
        remainingUses: res.code?.remainingUses,
        maxUses: res.code?.maxUses,
        expiresAt: res.code?.expiresAt,
        label: res.code?.label,
      });
    } catch (err) {
      setValidationResult({
        valid: false,
        message: err instanceof Error ? err.message : 'Could not validate code.',
      });
    } finally {
      setCheckingCode(false);
    }
  };

  const handleRedeem = async (e: FormEvent) => {
    e.preventDefault();
    const clean = inviteInput.trim();
    if (!clean) {
      setRedeemFeedback({type: 'error', text: 'Enter an invitation code to redeem.'});
      return;
    }
    setRedeeming(true);
    setRedeemFeedback(null);
    try {
      const freshIdToken = firebaseUser ? await firebaseUser.getIdToken() : firebaseIdToken || undefined;
      const res = await redeemBetaCode({
        code: clean,
        profileId: activeProfileId,
        displayName: displayNameInput.trim() || firebaseUser?.displayName || undefined,
        firebaseIdToken: freshIdToken,
      });

      if (!res.ok || !res.betaToken || !res.access) {
        setRedeemFeedback({
          type: 'error',
          text: res.error || 'Invitation code could not be redeemed.',
        });
        return;
      }

      onSaveReceipt({
        betaToken: res.betaToken,
        access: res.access,
      });

      if (firebaseUser) {
        void redeemInviteInFirestoreTransaction({
          codeId: res.access.codeId,
          user: firebaseUser,
          avatarMode,
        }).catch(() => {
          // Firestore mirror is best-effort when using standalone codes
        });
      }

      setValidationResult(null);
      setInviteInput('');
      setRedeemFeedback({
        type: 'success',
        text: `Welcome to the ${companionName} Beta! Pass ${res.access.codeId} is active for ${
          res.access.email || activeProfileLabel
        }.`,
      });
      await onRefreshStatus();
      if (effectiveAdminCredential) {
        void loadAdminOverview();
      }
      if (gateMode && onDismissGate) {
        onDismissGate();
      }
    } catch (err) {
      setRedeemFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Redemption failed.',
      });
    } finally {
      setRedeeming(false);
    }
  };

  const handleClaimOrLoginAdmin = async (e: FormEvent) => {
    e.preventDefault();
    setAdminAuthBusy(true);
    setAdminAuthError(null);
    try {
      if (betaStatus?.adminAuth?.needsClaim) {
        const res = await claimBetaAdminPasscode(passcodeInput);
        if (!res.ok || !res.adminToken) {
          setAdminAuthError(res.error || 'Could not configure admin passcode.');
          return;
        }
        onSetAdminToken(res.adminToken);
        setPasscodeInput('');
        await onRefreshStatus();
      } else {
        const res = await loginBetaAdmin({passcode: passcodeInput});
        if (!res.ok || !res.adminToken) {
          setAdminAuthError(res.error || 'Invalid administrator passcode.');
          return;
        }
        onSetAdminToken(res.adminToken);
        setPasscodeInput('');
      }
    } catch (err) {
      setAdminAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAdminAuthBusy(false);
    }
  };

  const handleAdminGoogleLogin = async () => {
    setAdminAuthBusy(true);
    setAdminAuthError(null);
    try {
      const user = firebaseUser || (await signInWithGooglePopup());
      const freshToken = await user.getIdToken();
      const res = await loginBetaAdmin({firebaseIdToken: freshToken});
      if (!res.ok || !res.adminToken) {
        setAdminAuthError(
          res.error || 'This Google account is not authorized as a beta administrator.'
        );
        return;
      }
      onSetAdminToken(res.adminToken);
      await onRefreshStatus();
    } catch (err) {
      setAdminAuthError(err instanceof Error ? err.message : 'Google admin sign-in failed.');
    } finally {
      setAdminAuthBusy(false);
    }
  };

  const handleToggleInviteGate = async () => {
    if (!effectiveAdminCredential) return;
    const next = !inviteGateEnabled;
    try {
      const res = await setBetaInviteGate(effectiveAdminCredential, next);
      setInviteGateEnabled(res.inviteGateEnabled);
      await onRefreshStatus();
      await loadAdminOverview();
    } catch (err) {
      setOverviewError(
        err instanceof Error ? err.message : 'Unable to update invite gate.'
      );
    }
  };

  const handleCreateCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!effectiveAdminCredential) return;
    setCreatingCode(true);
    setCreateCodeMsg(null);
    try {
      const res = await createBetaInviteCode(effectiveAdminCredential, {
        codeId: newCustomCode.trim() || undefined,
        label: newLabel.trim() || 'Private Beta Invite',
        maxUses: Number(newMaxUses) || 1,
        expiresInDays: Number(newExpiresDays) || 14,
      });
      if (!res.ok || !res.code) {
        setCreateCodeMsg({
          type: 'error',
          text: res.error || 'Could not create invitation code.',
        });
        return;
      }

      if (firebaseUser && betaStatus?.isAdminUser) {
        void syncInviteCodeToFirestore(res.code, firebaseUser.uid).catch(() => {
          // Non-blocking Firestore sync
        });
      }

      setNewCustomCode('');
      setCreateCodeMsg({
        type: 'success',
        text: `Created ${res.code.codeId} (${res.code.maxUses} ${
          res.code.maxUses === 1 ? 'seat' : 'seats'
        }, expires ${formatShortDate(res.code.expiresAt)}).`,
      });
      await loadAdminOverview();
    } catch (err) {
      setCreateCodeMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to create code.',
      });
    } finally {
      setCreatingCode(false);
    }
  };

  const handleRevokeCode = async (codeId: string) => {
    if (!effectiveAdminCredential) return;
    const res = await revokeBetaInviteCode(
      effectiveAdminCredential,
      codeId,
      revokeUsersOnCodeRevoke
    );
    if (res.ok) {
      if (firebaseUser && betaStatus?.isAdminUser) {
        void revokeInviteCodeInFirestore(codeId).catch(() => {});
      }
      await onRefreshStatus();
      await loadAdminOverview();
    }
  };

  const handleRevokeUser = async (accessId: string) => {
    if (!effectiveAdminCredential) return;
    const res = await revokeBetaUserAccess(
      effectiveAdminCredential,
      accessId,
      'Revoked by beta administrator'
    );
    if (res.ok) {
      await onRefreshStatus();
      await loadAdminOverview();
    }
  };

  const handleRestoreUser = async (accessId: string) => {
    if (!effectiveAdminCredential) return;
    const res = await restoreBetaUserAccess(effectiveAdminCredential, accessId);
    if (res.ok) {
      await onRefreshStatus();
      await loadAdminOverview();
    }
  };

  const shareOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'https://aria-companion.app';

  const activeAccess = betaStatus?.access || betaReceipt?.access || null;
  const isRevoked = activeAccess?.status === 'revoked' || betaStatus?.reason === 'Access revoked';

  return (
    <div
      className={
        gateMode
          ? 'mx-auto w-full max-w-xl rounded-2xl border border-white/10 bg-[#121620] p-6 shadow-2xl'
          : 'flex h-full flex-col overflow-y-auto px-5 py-5'
      }
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#e2a66e]">
            <Ticket className="h-3.5 w-3.5" />
            {gateMode ? 'Private Beta Invitation Required' : 'Private Beta Program'}
          </div>
          <h2 className="mt-1 font-display text-2xl font-medium tracking-tight text-[#f3f1ec]">
            {gateMode ? `Welcome to ${companionName} Beta` : 'Beta Access & Invites'}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[#9da3b0]">
            {gateMode
              ? 'Enter a single-use or cohort invitation code to unlock your private companion space.'
              : 'Redeem an invitation code, link your Google account or profile, and manage beta invitations.'}
          </p>
        </div>

        <span
          className={`shrink-0 rounded-md border px-2.5 py-1 text-[11px] font-medium ${
            betaStatus?.authorized
              ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
              : isRevoked
                ? 'border-rose-400/30 bg-rose-500/10 text-rose-200'
                : 'border-amber-400/30 bg-amber-500/10 text-amber-200'
          }`}
        >
          {betaStatus?.authorized
            ? betaStatus?.inviteGateEnabled
              ? 'Verified Access'
              : 'Open Preview'
            : isRevoked
              ? 'Access Revoked'
              : 'Invite Required'}
        </span>
      </div>

      {/* Onboarding & Account Association Card */}
      <section className="mt-5 rounded-xl border border-white/[0.08] bg-[#141822] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#d8dce5]">
            <Sparkles className="h-3.5 w-3.5 text-[#e2a66e]" />
            Your Beta Pass & Account
          </div>
          <span className="font-mono text-[11px] text-[#8d93a1]">
            Profile: {activeProfileLabel}
          </span>
        </div>

        {/* Google Auth Link Row */}
        <div className="mt-3 rounded-lg border border-white/[0.07] bg-[#0e1118] px-3 py-2.5">
          {firebaseUser ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-[#f3f1ec]">
                    <UserCheck className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="truncate">
                      {firebaseUser.email || firebaseUser.displayName}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#8d93a1]">
                    {firebaseUser.emailVerified ? 'Google identity verified' : 'Email unverified'}
                    {betaStatus?.isAdminUser ? ' · Beta Admin' : ''}
                    {firestoreProfile ? ' · Cloud Profile Synced' : ''}
                  </p>
                  <div className="mt-1 flex items-center gap-1.5 font-mono text-[10px] text-[#8d93a1]">
                    <span>UID: {firebaseUser.uid}</span>
                    <button
                      type="button"
                      onClick={() => void copyText('uid', firebaseUser.uid)}
                      title="Copy Firebase UID"
                      className="rounded border border-white/10 p-0.5 text-[#8d93a1] transition hover:text-[#f3f1ec]"
                    >
                      {copiedId === 'uid' ? (
                        <Check className="h-2.5 w-2.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-2.5 w-2.5" />
                      )}
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {betaReceipt?.betaToken &&
                    activeAccess?.firebaseUid !== firebaseUser.uid && (
                      <button
                        type="button"
                        disabled={associating}
                        onClick={() => void handleLinkCurrentAccount()}
                        className="rounded-lg border border-[#e2a66e]/40 bg-[#e2a66e]/15 px-2.5 py-1.5 text-[11px] font-medium text-[#f5d5aa] transition hover:bg-[#e2a66e]/25 disabled:opacity-50"
                      >
                        {associating ? 'Linking...' : 'Link Pass to Account'}
                      </button>
                    )}
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={() => void handleGoogleSignOut()}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-[11px] text-[#9da3b0] transition hover:border-white/20 hover:text-[#f3f1ec]"
                  >
                    <LogOut className="h-3 w-3" />
                    Sign out
                  </button>
                </div>
              </div>

              {!gateMode && (
                <div className="flex gap-2 border-t border-white/[0.06] pt-2.5">
                  <input
                    type="text"
                    value={displayNameInput}
                    onChange={(e) => setDisplayNameInput(e.target.value)}
                    placeholder={firestoreProfile?.displayName || 'Cloud profile display name'}
                    maxLength={80}
                    className="min-w-0 flex-1 rounded-lg border border-white/12 bg-[#141822] px-2.5 py-1.5 text-xs text-[#f3f1ec] placeholder:text-[#5c6270] focus:border-[#e2a66e] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={savingCloudName}
                    onClick={() => void handleSaveCloudDisplayName()}
                    className="shrink-0 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#f3f1ec] disabled:opacity-50"
                  >
                    {savingCloudName ? 'Saving...' : 'Save Cloud Profile'}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#d8dce5]">
                  {authReady ? 'Google Account Sign-In' : 'Checking Google session...'}
                </p>
                <p className="text-[11px] text-[#8d93a1]">
                  Sign in with Google to create your cloud profile and link beta access across refreshes.
                </p>
              </div>
              <button
                type="button"
                disabled={authBusy || !authReady}
                onClick={() => void handleGoogleSignIn()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-[#f3f1ec] transition hover:border-[#e2a66e]/50 disabled:opacity-50"
              >
                <LogIn className="h-3.5 w-3.5 text-[#e2a66e]" />
                {authBusy ? 'Signing in...' : 'Sign in with Google'}
              </button>
            </div>
          )}
        </div>

        {!gateMode && (
          <div className="mt-2.5">
            <button
              type="button"
              onClick={() => setOwnershipOpen((prev) => !prev)}
              className="text-[11px] font-medium text-[#9da3b0] underline-offset-4 hover:text-[#e2a66e] hover:underline"
            >
              {ownershipOpen
                ? 'Hide Firestore ownership check'
                : 'Verify account & Firestore ownership'}
            </button>

            {ownershipOpen && (
              <div className="mt-2 space-y-2 rounded-lg border border-white/[0.07] bg-[#0e1118] p-3 text-xs">
                <p className="text-[11px] text-[#9da3b0]">
                  Verifies reading/writing your own <span className="font-mono">/users/{firebaseUser?.uid || '{uid}'}</span> record and confirms cross-user reads are blocked.
                </p>
                <button
                  type="button"
                  disabled={ownershipBusy}
                  onClick={() => void handleRunOwnershipCheck()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 py-1.5 text-[11px] font-medium text-[#f3f1ec] transition hover:border-[#e2a66e]/50 disabled:opacity-50"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-[#e2a66e]" />
                  {ownershipBusy ? 'Checking rules...' : 'Run Ownership Check'}
                </button>
                {ownershipCheckResult && (
                  <div
                    className={`space-y-1 rounded-lg border px-2.5 py-2 text-[11px] ${
                      ownershipCheckResult.ok
                        ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200'
                        : 'border-amber-400/25 bg-amber-500/10 text-amber-200'
                    }`}
                  >
                    {ownershipCheckResult.ownCheck && <p>{ownershipCheckResult.ownCheck}</p>}
                    {ownershipCheckResult.crossUserCheck && (
                      <p>{ownershipCheckResult.crossUserCheck}</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Active Pass Display */}
        {activeAccess && (
          <div
            className={`mt-3 rounded-lg border px-3 py-2.5 text-xs ${
              activeAccess.status === 'active'
                ? 'border-emerald-400/25 bg-emerald-500/[0.07]'
                : 'border-rose-400/30 bg-rose-500/[0.08]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {activeAccess.status === 'active' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                ) : (
                  <Ban className="h-4 w-4 text-rose-400" />
                )}
                <span className="font-mono font-semibold text-[#f3f1ec]">
                  {activeAccess.codeId}
                </span>
              </div>
              <span className="text-[11px] text-[#9da3b0]">
                Redeemed {formatShortDate(activeAccess.redeemedAt)}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-[#b4bac6]">
              Associated with{' '}
              <span className="text-[#f3f1ec]">
                {activeAccess.email || activeAccess.displayName || `Profile (${activeAccess.profileId})`}
              </span>
              {activeAccess.status === 'revoked'
                ? ' — Access has been revoked by an administrator.'
                : ''}
            </p>
          </div>
        )}

        {/* Redeem Form */}
        {(!activeAccess || activeAccess.status === 'revoked') && (
          <form onSubmit={handleRedeem} className="mt-4 space-y-3">
            <div>
              <label className="block text-[11px] font-medium text-[#9da3b0]">
                Invitation Code
              </label>
              <div className="mt-1.5 flex gap-2">
                <input
                  type="text"
                  value={inviteInput}
                  onChange={(e) => {
                    setInviteInput(e.target.value.toUpperCase());
                    setValidationResult(null);
                  }}
                  placeholder="ARIA-XXXX-XXXX"
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-0 flex-1 rounded-lg border border-white/12 bg-[#0e1118] px-3 py-2 font-mono text-sm uppercase tracking-wider text-[#f3f1ec] placeholder:text-[#5c6270] focus:border-[#e2a66e] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={checkingCode}
                  onClick={() => void handleCheckCode()}
                  className="shrink-0 rounded-lg border border-white/12 bg-white/[0.04] px-3 py-2 text-xs font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#f3f1ec] disabled:opacity-50"
                >
                  {checkingCode ? 'Checking...' : 'Check'}
                </button>
              </div>
            </div>

            {!firebaseUser && (
              <div>
                <label className="block text-[11px] font-medium text-[#9da3b0]">
                  Display Name (optional)
                </label>
                <input
                  type="text"
                  value={displayNameInput}
                  onChange={(e) => setDisplayNameInput(e.target.value)}
                  placeholder="How should we list your beta seat?"
                  maxLength={80}
                  className="mt-1 w-full rounded-lg border border-white/12 bg-[#0e1118] px-3 py-2 text-xs text-[#f3f1ec] placeholder:text-[#5c6270] focus:border-[#e2a66e] focus:outline-none"
                />
              </div>
            )}

            {validationResult && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs ${
                  validationResult.valid
                    ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-400/25 bg-rose-500/10 text-rose-200'
                }`}
              >
                <p className="font-medium">{validationResult.message}</p>
                {validationResult.valid && validationResult.expiresAt && (
                  <p className="mt-0.5 text-[11px] opacity-85">
                    {validationResult.label} · {validationResult.remainingUses}/
                    {validationResult.maxUses} seats left · Expires{' '}
                    {formatShortDate(validationResult.expiresAt)}
                  </p>
                )}
              </div>
            )}

            {redeemFeedback && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs ${
                  redeemFeedback.type === 'success'
                    ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-400/30 bg-rose-500/10 text-rose-200'
                }`}
              >
                {redeemFeedback.text}
              </div>
            )}

            <button
              type="submit"
              disabled={redeeming}
              className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[#e2a66e] px-4 text-sm font-semibold text-[#14100b] transition hover:bg-[#eab582] disabled:opacity-50"
            >
              <KeyRound className="h-4 w-4" />
              {redeeming ? 'Activating Invite...' : 'Redeem Invitation Code'}
            </button>
          </form>
        )}

        {activeAccess?.status === 'active' && redeemFeedback && (
          <div
            className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
              redeemFeedback.type === 'success'
                ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-400/30 bg-rose-500/10 text-rose-200'
            }`}
          >
            {redeemFeedback.text}
          </div>
        )}
      </section>

      {/* Administrator Dashboard or Unlock Card */}
      {gateMode ? (
        <div className="mt-4">
          <button
            type="button"
            onClick={() => setAdminAuthExpanded((prev) => !prev)}
            className="text-xs font-medium text-[#9da3b0] underline-offset-4 hover:text-[#e2a66e] hover:underline"
          >
            {adminAuthExpanded ? 'Hide administrator access' : 'Administrator sign-in'}
          </button>
        </div>
      ) : null}

      {(adminAuthExpanded || effectiveAdminCredential) && (
        <section className="mt-5 rounded-xl border border-white/[0.08] bg-[#141822] p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#d8dce5]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#e2a66e]" />
              Administrator Dashboard
            </div>
            {effectiveAdminCredential && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadAdminOverview()}
                  disabled={overviewLoading}
                  title="Refresh overview"
                  className="rounded-lg border border-white/10 p-1.5 text-[#9da3b0] transition hover:border-white/25 hover:text-[#f3f1ec]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${overviewLoading ? 'animate-spin' : ''}`} />
                </button>
                {adminToken && (
                  <button
                    type="button"
                    onClick={() => onSetAdminToken(null)}
                    className="rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-[#9da3b0] transition hover:border-white/25 hover:text-[#f3f1ec]"
                  >
                    Lock
                  </button>
                )}
              </div>
            )}
          </div>

          {!effectiveAdminCredential ? (
            <div className="mt-3 space-y-3">
              <p className="text-xs leading-relaxed text-[#9da3b0]">
                {betaStatus?.adminAuth?.needsClaim
                  ? 'First-time setup: create an administrator passcode (at least 8 characters) or sign in with your authorized Google account to generate and revoke invitation codes.'
                  : 'Sign in with your authorized Google account or administrator passcode to manage beta invites and view analytics.'}
              </p>

              <button
                type="button"
                disabled={adminAuthBusy}
                onClick={() => void handleAdminGoogleLogin()}
                className="inline-flex min-h-[38px] w-full items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-medium text-[#f3f1ec] transition hover:border-[#e2a66e]/50"
              >
                <LogIn className="h-3.5 w-3.5 text-[#e2a66e]" />
                Unlock with Admin Google Account
              </button>

              <form onSubmit={handleClaimOrLoginAdmin} className="space-y-2.5 border-t border-white/[0.07] pt-3">
                <label className="block text-[11px] font-medium text-[#9da3b0]">
                  {betaStatus?.adminAuth?.needsClaim
                    ? 'Set Initial Admin Passcode'
                    : 'Administrator Passcode'}
                </label>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    placeholder={
                      betaStatus?.adminAuth?.needsClaim
                        ? 'Minimum 8 characters'
                        : 'Enter passcode'
                    }
                    minLength={betaStatus?.adminAuth?.needsClaim ? 8 : 1}
                    className="min-w-0 flex-1 rounded-lg border border-white/12 bg-[#0e1118] px-3 py-2 text-xs text-[#f3f1ec] placeholder:text-[#5c6270] focus:border-[#e2a66e] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={adminAuthBusy}
                    className="shrink-0 rounded-lg bg-[#e2a66e] px-3.5 py-2 text-xs font-semibold text-[#14100b] transition hover:bg-[#eab582] disabled:opacity-50"
                  >
                    {adminAuthBusy
                      ? 'Verifying...'
                      : betaStatus?.adminAuth?.needsClaim
                        ? 'Save & Unlock'
                        : 'Unlock'}
                  </button>
                </div>
                {adminAuthError && (
                  <p className="text-xs text-rose-300">{adminAuthError}</p>
                )}
              </form>
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {overviewError && (
                <div className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  {overviewError}
                </div>
              )}

              {/* Invite Gate Enforcement Toggle */}
              <div className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-[#0e1118] px-3.5 py-3">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-medium text-[#f3f1ec]">
                    {inviteGateEnabled ? (
                      <Lock className="h-3.5 w-3.5 text-[#e2a66e]" />
                    ) : (
                      <Unlock className="h-3.5 w-3.5 text-[#8d93a1]" />
                    )}
                    Require Invitation Code to Access {companionName}
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#8d93a1]">
                    {inviteGateEnabled
                      ? 'Only redeemed invite holders and signed-in admins can enter.'
                      : 'Open preview mode — invite codes are optional until enabled.'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={inviteGateEnabled}
                  onClick={() => void handleToggleInviteGate()}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                    inviteGateEnabled
                      ? 'border-[#e2a66e] bg-[#e2a66e]'
                      : 'border-white/15 bg-white/10'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-[#0b0d12] transition ${
                      inviteGateEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {/* Sub-navigation */}
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-white/[0.08] bg-[#0e1118] p-1 text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setAdminSubTab('codes')}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 transition ${
                    adminSubTab === 'codes'
                      ? 'bg-[#e2a66e] text-[#14100b] font-semibold'
                      : 'text-[#9da3b0] hover:text-[#f3f1ec]'
                  }`}
                >
                  <Ticket className="h-3.5 w-3.5" />
                  Codes ({codes.length})
                </button>
                <button
                  type="button"
                  onClick={() => setAdminSubTab('users')}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 transition ${
                    adminSubTab === 'users'
                      ? 'bg-[#e2a66e] text-[#14100b] font-semibold'
                      : 'text-[#9da3b0] hover:text-[#f3f1ec]'
                  }`}
                >
                  <Users className="h-3.5 w-3.5" />
                  Users ({users.length})
                </button>
                <button
                  type="button"
                  onClick={() => setAdminSubTab('analytics')}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 transition ${
                    adminSubTab === 'analytics'
                      ? 'bg-[#e2a66e] text-[#14100b] font-semibold'
                      : 'text-[#9da3b0] hover:text-[#f3f1ec]'
                  }`}
                >
                  <BarChart3 className="h-3.5 w-3.5" />
                  Analytics
                </button>
              </div>

              {/* CODES SUB-TAB */}
              {adminSubTab === 'codes' && (
                <div className="space-y-4">
                  <form
                    onSubmit={handleCreateCode}
                    className="space-y-2.5 rounded-lg border border-white/[0.07] bg-[#0e1118] p-3"
                  >
                    <div className="text-xs font-medium text-[#f3f1ec]">
                      Generate Invitation Code
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label className="block text-[11px] text-[#8d93a1]">Label</label>
                        <input
                          type="text"
                          value={newLabel}
                          onChange={(e) => setNewLabel(e.target.value)}
                          maxLength={80}
                          placeholder="Cohort or person name"
                          className="mt-1 w-full rounded-lg border border-white/12 bg-[#141822] px-2.5 py-1.5 text-xs text-[#f3f1ec] focus:border-[#e2a66e] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#8d93a1]">
                          Custom Code (optional)
                        </label>
                        <input
                          type="text"
                          value={newCustomCode}
                          onChange={(e) => setNewCustomCode(e.target.value.toUpperCase())}
                          maxLength={32}
                          placeholder="Auto-generate ARIA-XXXX-XXXX"
                          className="mt-1 w-full rounded-lg border border-white/12 bg-[#141822] px-2.5 py-1.5 font-mono text-xs uppercase text-[#f3f1ec] placeholder:text-[#5c6270] focus:border-[#e2a66e] focus:outline-none"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] text-[#8d93a1]">
                          Max Seats (1 = single-use)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={500}
                          value={newMaxUses}
                          onChange={(e) => setNewMaxUses(Number(e.target.value))}
                          className="mt-1 w-full rounded-lg border border-white/12 bg-[#141822] px-2.5 py-1.5 text-xs text-[#f3f1ec] focus:border-[#e2a66e] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#8d93a1]">
                          Expires In (days)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={365}
                          value={newExpiresDays}
                          onChange={(e) => setNewExpiresDays(Number(e.target.value))}
                          className="mt-1 w-full rounded-lg border border-white/12 bg-[#141822] px-2.5 py-1.5 text-xs text-[#f3f1ec] focus:border-[#e2a66e] focus:outline-none"
                        />
                      </div>
                    </div>

                    {createCodeMsg && (
                      <p
                        className={`text-xs ${
                          createCodeMsg.type === 'success' ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {createCodeMsg.text}
                      </p>
                    )}

                    <button
                      type="submit"
                      disabled={creatingCode}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#e2a66e] px-3 py-2 text-xs font-semibold text-[#14100b] transition hover:bg-[#eab582] disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {creatingCode ? 'Generating...' : 'Generate Invite Code'}
                    </button>
                  </form>

                  <label className="flex items-center gap-2 text-[11px] text-[#9da3b0]">
                    <input
                      type="checkbox"
                      checked={revokeUsersOnCodeRevoke}
                      onChange={(e) => setRevokeUsersOnCodeRevoke(e.target.checked)}
                      className="rounded border-white/20 bg-[#0e1118]"
                    />
                    When revoking a code, also revoke users who already redeemed it
                  </label>

                  {codes.length === 0 ? (
                    <p className="py-4 text-center text-xs text-[#8d93a1]">
                      No invitation codes created yet. Generate your first invite above.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {codes.map((code) => {
                        const status = getCodeStatus(code);
                        const inviteLink = `${shareOrigin}/?invite=${encodeURIComponent(
                          code.codeId
                        )}`;
                        return (
                          <div
                            key={code.codeId}
                            className="rounded-lg border border-white/[0.08] bg-[#0e1118] p-3"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-xs font-semibold text-[#f3f1ec]">
                                    {code.codeId}
                                  </span>
                                  <span
                                    className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${status.tone}`}
                                  >
                                    {status.label}
                                  </span>
                                </div>
                                <p className="mt-0.5 text-[11px] text-[#9da3b0]">
                                  {code.label} · {code.usedCount}/{code.maxUses} seats · Expires{' '}
                                  {formatShortDate(code.expiresAt)}
                                </p>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void copyText(`code-${code.codeId}`, code.codeId)}
                                  title="Copy code"
                                  className="rounded border border-white/10 p-1.5 text-[#9da3b0] transition hover:border-white/25 hover:text-[#f3f1ec]"
                                >
                                  {copiedId === `code-${code.codeId}` ? (
                                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                                  ) : (
                                    <Copy className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void copyText(`link-${code.codeId}`, inviteLink)}
                                  title="Copy invite link"
                                  className="rounded border border-white/10 p-1.5 text-[#9da3b0] transition hover:border-white/25 hover:text-[#f3f1ec]"
                                >
                                  {copiedId === `link-${code.codeId}` ? (
                                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                                  ) : (
                                    <Link2 className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                {!code.revoked && (
                                  <button
                                    type="button"
                                    onClick={() => void handleRevokeCode(code.codeId)}
                                    title="Revoke code"
                                    className="rounded border border-rose-400/25 px-2 py-1 text-[11px] font-medium text-rose-200 transition hover:bg-rose-500/15"
                                  >
                                    Revoke
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* USERS SUB-TAB */}
              {adminSubTab === 'users' && (
                <div className="space-y-2">
                  {users.length === 0 ? (
                    <p className="py-4 text-center text-xs text-[#8d93a1]">
                      No registered beta users yet.
                    </p>
                  ) : (
                    users.map((u) => (
                      <div
                        key={u.accessId}
                        className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#0e1118] p-3"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-xs font-medium text-[#f3f1ec]">
                              {u.email || u.displayName || `Profile (${u.profileId})`}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                                u.status === 'active'
                                  ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                                  : 'border-rose-400/30 bg-rose-500/10 text-rose-200'
                              }`}
                            >
                              {u.status === 'active' ? 'Active' : 'Revoked'}
                            </span>
                          </div>
                          <p className="mt-0.5 font-mono text-[11px] text-[#8d93a1]">
                            Code: {u.codeId} · Joined {formatShortDate(u.redeemedAt)}
                          </p>
                        </div>
                        {u.status === 'active' ? (
                          <button
                            type="button"
                            onClick={() => void handleRevokeUser(u.accessId)}
                            className="inline-flex shrink-0 items-center gap-1 rounded border border-rose-400/25 px-2.5 py-1 text-[11px] font-medium text-rose-200 transition hover:bg-rose-500/15"
                          >
                            <Ban className="h-3 w-3" />
                            Revoke
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleRestoreUser(u.accessId)}
                            className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-400/25 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/15"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Restore
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* ANALYTICS SUB-TAB */}
              {adminSubTab === 'analytics' && analytics && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg border border-white/[0.07] bg-[#0e1118] p-3">
                      <div className="text-[11px] text-[#8d93a1]">Active / Total Codes</div>
                      <div className="mt-1 font-display text-lg font-medium text-[#f3f1ec]">
                        {analytics.activeCodes} / {analytics.totalCodes}
                      </div>
                      <div className="text-[10px] text-[#8d93a1]">
                        {analytics.exhaustedCodes} used ·{' '}
                        {analytics.expiredCodes} expired · {analytics.revokedCodes} revoked
                      </div>
                    </div>
                    <div className="rounded-lg border border-white/[0.07] bg-[#0e1118] p-3">
                      <div className="text-[11px] text-[#8d93a1]">Seats Redeemed</div>
                      <div className="mt-1 font-display text-lg font-medium text-[#f3f1ec]">
                        {analytics.redeemedSeats} / {analytics.totalSeats}
                      </div>
                      <div className="text-[10px] text-[#8d93a1]">
                        {analytics.conversionRatePercent}% conversion ·{' '}
                        {analytics.remainingActiveSeats} open seats
                      </div>
                    </div>
                    <div className="rounded-lg border border-white/[0.07] bg-[#0e1118] p-3">
                      <div className="text-[11px] text-[#8d93a1]">Registered Beta Users</div>
                      <div className="mt-1 font-display text-lg font-medium text-[#f3f1ec]">
                        {analytics.activeUsers} active
                      </div>
                      <div className="text-[10px] text-[#8d93a1]">
                        {analytics.totalRegisteredUsers} total · {analytics.revokedUsers} revoked
                      </div>
                    </div>
                    <div className="rounded-lg border border-white/[0.07] bg-[#0e1118] p-3">
                      <div className="text-[11px] text-[#8d93a1]">Protection Events</div>
                      <div className="mt-1 font-display text-lg font-medium text-[#f3f1ec]">
                        {analytics.totalFailedAttempts}
                      </div>
                      <div className="text-[10px] text-[#8d93a1]">
                        {analytics.activeLockouts} active IP lockouts
                      </div>
                    </div>
                  </div>

                  {analytics.recentRedemptions.length > 0 && (
                    <div className="rounded-lg border border-white/[0.07] bg-[#0e1118] p-3">
                      <div className="mb-2 text-[11px] font-medium text-[#d8dce5]">
                        Recent Redemptions
                      </div>
                      <div className="space-y-1.5">
                        {analytics.recentRedemptions.slice(0, 8).map((ev) => (
                          <div
                            key={ev.redemptionId}
                            className="flex items-center justify-between text-[11px] text-[#9da3b0]"
                          >
                            <span className="truncate">
                              <span className="font-mono text-[#e2a66e]">{ev.codeId}</span> ·{' '}
                              {ev.email || ev.displayName || ev.profileId}
                            </span>
                            <span className="shrink-0 text-[10px] text-[#6d7382]">
                              {formatDateTime(ev.redeemedAt)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {analytics.recentFailures.length > 0 && (
                    <div className="rounded-lg border border-amber-400/20 bg-[#0e1118] p-3">
                      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-amber-200">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Recent Blocked / Failed Attempts
                      </div>
                      <div className="space-y-1.5">
                        {analytics.recentFailures.slice(0, 6).map((f) => (
                          <div
                            key={f.id}
                            className="flex items-center justify-between text-[11px] text-[#9da3b0]"
                          >
                            <span className="truncate">
                              <span className="font-mono text-[#d8dce5]">{f.codeHint}</span> ·{' '}
                              {f.reason}
                            </span>
                            <span className="shrink-0 text-[10px] text-[#6d7382]">
                              {formatDateTime(f.timestamp)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
