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

export async function signInWithGooglePopup(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({prompt: 'select_account'});
  const result = await signInWithPopup(auth, provider);
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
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
