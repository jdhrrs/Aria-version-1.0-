import {
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  increment,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import type {BetaInviteCode} from '../types';
import {auth, db, handleFirestoreError, OperationType} from './firebase';

export interface FirestoreUserProfile {
  uid: string;
  displayName: string;
  avatarMode: 'portrait' | 'vrm';
  betaAccessVerified: boolean;
  betaCodeId?: string;
  cloudSyncEnabled: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export async function signInWithGooglePopup(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({prompt: 'select_account'});
  const result = await signInWithPopup(auth, provider);
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

function toIsoTimestamp(value: unknown): string | undefined {
  if (value && typeof value === 'object' && 'toDate' in value && typeof (value as {toDate: () => Date}).toDate === 'function') {
    return (value as {toDate: () => Date}).toDate().toISOString();
  }
  return undefined;
}

/**
 * Ensures `/users/{uid}` and `/users/{uid}/private/contact` exist in Firestore
 * for a verified signed-in Google user, obeying firestore.rules ownership constraints.
 */
export async function ensureFirestoreUserProfile(
  user: User,
  avatarMode: 'portrait' | 'vrm'
): Promise<FirestoreUserProfile | null> {
  if (!user.emailVerified) return null;

  const userPath = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);
  const privatePath = `users/${user.uid}/private/contact`;
  const privateRef = doc(db, 'users', user.uid, 'private', 'contact');
  const safeAvatarMode: 'portrait' | 'vrm' = avatarMode === 'vrm' ? 'vrm' : 'portrait';

  let snap;
  try {
    snap = await getDoc(userRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  if (!snap.exists()) {
    const safeName = (user.displayName || user.email?.split('@')[0] || 'Aria Member')
      .trim()
      .slice(0, 80) || 'Aria Member';
    try {
      await setDoc(userRef, {
        uid: user.uid,
        displayName: safeName,
        avatarMode: safeAvatarMode,
        betaAccessVerified: false,
        cloudSyncEnabled: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, userPath);
    }
  }

  if (user.email && user.email.trim().length >= 3) {
    let privateSnap;
    try {
      privateSnap = await getDoc(privateRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, privatePath);
    }

    if (!privateSnap.exists()) {
      try {
        await setDoc(privateRef, {
          ownerId: user.uid,
          email: user.email.trim().slice(0, 160),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, privatePath);
      }
    }
  }

  try {
    const fresh = await getDoc(userRef);
    if (!fresh.exists()) return null;
    const data = fresh.data();
    return {
      uid: String(data.uid || user.uid),
      displayName: String(data.displayName || user.displayName || 'Aria Member'),
      avatarMode: data.avatarMode === 'vrm' ? 'vrm' : 'portrait',
      betaAccessVerified: Boolean(data.betaAccessVerified),
      betaCodeId: typeof data.betaCodeId === 'string' ? data.betaCodeId : undefined,
      cloudSyncEnabled: Boolean(data.cloudSyncEnabled),
      createdAt: toIsoTimestamp(data.createdAt),
      updatedAt: toIsoTimestamp(data.updatedAt),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }
}

export async function updateFirestoreUserDisplayName(
  user: User,
  displayName: string,
  avatarMode: 'portrait' | 'vrm'
): Promise<FirestoreUserProfile> {
  const path = `users/${user.uid}`;
  const cleanName = displayName.trim().slice(0, 80) || 'Aria Member';
  try {
    const userRef = doc(db, 'users', user.uid);
    await updateDoc(userRef, {
      displayName: cleanName,
      avatarMode,
      updatedAt: serverTimestamp(),
    });
    const fresh = await getDoc(userRef);
    const data = fresh.data() || {};
    return {
      uid: String(data.uid || user.uid),
      displayName: String(data.displayName || cleanName),
      avatarMode: data.avatarMode === 'vrm' ? 'vrm' : 'portrait',
      betaAccessVerified: Boolean(data.betaAccessVerified),
      betaCodeId: typeof data.betaCodeId === 'string' ? data.betaCodeId : undefined,
      cloudSyncEnabled: Boolean(data.cloudSyncEnabled),
      createdAt: toIsoTimestamp(data.createdAt),
      updatedAt: toIsoTimestamp(data.updatedAt),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

/**
 * Verifies own-document read & update against `/users/{uid}` and `/users/{uid}/private/contact`.
 */
export async function verifyOwnFirestoreOwnership(
  user: User,
  avatarMode: 'portrait' | 'vrm'
): Promise<{
  ok: boolean;
  uid: string;
  privateEmailMatched: boolean;
  updatedAt?: string;
}> {
  const profile = await ensureFirestoreUserProfile(user, avatarMode);
  if (!profile) {
    throw new Error('Google email must be verified before writing a Firestore profile.');
  }
  const updated = await updateFirestoreUserDisplayName(user, profile.displayName, avatarMode);

  const privatePath = `users/${user.uid}/private/contact`;
  try {
    const privSnap = await getDoc(doc(db, 'users', user.uid, 'private', 'contact'));
    const privData = privSnap.exists() ? privSnap.data() : null;
    return {
      ok: updated.uid === user.uid,
      uid: updated.uid,
      privateEmailMatched: Boolean(privData && privData.ownerId === user.uid),
      updatedAt: updated.updatedAt,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, privatePath);
  }
}

/**
 * Tests that Firestore security rules reject reading another user's `/users/{targetUid}` document
 * (or any `/users/*` document while signed out).
 */
export async function verifyCrossUserAccessDenied(targetUid: string): Promise<{
  deniedAsExpected: boolean;
  message: string;
}> {
  const path = `users/${targetUid}`;
  try {
    await getDoc(doc(db, 'users', targetUid));
    return {
      deniedAsExpected: false,
      message: `Unexpectedly read ${path} without ownership.`,
    };
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.GET, path);
    } catch (wrapped) {
      const msg = wrapped instanceof Error ? wrapped.message : String(wrapped);
      const denied = /permission|insufficient|unauthorized/i.test(msg);
      return {
        deniedAsExpected: denied,
        message: denied
          ? `Blocked as expected on ${path} (Missing or insufficient permissions).`
          : msg,
      };
    }
  }
}

/**
 * Mirrors an admin-created invite code into Firestore `/betaCodes/{codeId}`
 * when the signed-in user is verified admin, matching firestore.rules.
 */
export async function syncInviteCodeToFirestore(code: BetaInviteCode, adminUid: string): Promise<void> {
  if (!auth.currentUser) return;
  const path = `betaCodes/${code.codeId}`;
  try {
    await setDoc(doc(db, 'betaCodes', code.codeId), {
      codeId: code.codeId,
      label: code.label,
      maxUses: code.maxUses,
      usedCount: code.usedCount,
      revoked: code.revoked,
      expiresAt: Timestamp.fromDate(new Date(code.expiresAt)),
      createdBy: adminUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function revokeInviteCodeInFirestore(codeId: string): Promise<void> {
  if (!auth.currentUser) return;
  const path = `betaCodes/${codeId}`;
  try {
    const ref = doc(db, 'betaCodes', codeId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    await updateDoc(ref, {
      revoked: true,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

/**
 * Performs an atomic Firestore transaction across `/betaCodes/{codeId}`,
 * `/betaRedemptions/{codeId}_{uid}`, and `/users/{uid}` when the user is
 * signed in with a verified Google account and the code exists in Firestore.
 */
export async function redeemInviteInFirestoreTransaction(params: {
  codeId: string;
  user: User;
  avatarMode: 'portrait' | 'vrm';
}): Promise<void> {
  const {codeId, user, avatarMode} = params;
  if (!user.emailVerified) return;

  const codeRef = doc(db, 'betaCodes', codeId);
  const redemptionId = `${codeId}_${user.uid}`;
  const redemptionRef = doc(db, 'betaRedemptions', redemptionId);
  const userRef = doc(db, 'users', user.uid);
  const path = `betaRedemptions/${redemptionId}`;

  try {
    await runTransaction(db, async (tx) => {
      const [codeSnap, redemptionSnap, userSnap] = await Promise.all([
        tx.get(codeRef),
        tx.get(redemptionRef),
        tx.get(userRef),
      ]);

      // If this code was generated on a non-Firestore session, only sync user profile below
      if (!codeSnap.exists()) {
        if (!userSnap.exists()) {
          tx.set(userRef, {
            uid: user.uid,
            displayName: (user.displayName || 'Beta Member').slice(0, 80),
            avatarMode,
            betaAccessVerified: false,
            cloudSyncEnabled: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        return;
      }

      if (redemptionSnap.exists()) {
        throw new Error('This Google account has already redeemed this invitation code.');
      }

      const data = codeSnap.data();
      if (data.revoked === true) {
        throw new Error('This invitation code has been revoked.');
      }
      if (Number(data.usedCount) >= Number(data.maxUses)) {
        throw new Error('This invitation code has already reached its usage limit.');
      }

      tx.update(codeRef, {
        usedCount: increment(1),
        updatedAt: serverTimestamp(),
      });

      tx.set(redemptionRef, {
        codeId,
        userId: user.uid,
        redeemedAt: serverTimestamp(),
      });

      if (!userSnap.exists()) {
        tx.set(userRef, {
          uid: user.uid,
          displayName: (user.displayName || 'Beta Member').slice(0, 80),
          avatarMode,
          betaAccessVerified: true,
          betaCodeId: codeId,
          cloudSyncEnabled: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.update(userRef, {
          betaAccessVerified: true,
          betaCodeId: codeId,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}
