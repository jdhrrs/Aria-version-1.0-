# Firestore Security Specification — Aria Companion

## 1. Data Invariants
1. **Owner & Verified Identity**: Every user-owned document (`users/{userId}`, `private`, `companions`, `messages`, `memories`, `knowledge`, `usageEvents`) requires `request.auth != null`, `request.auth.token.email_verified == true`, and matching `uid`/`ownerId == request.auth.uid == userId`.
2. **PII Isolation**: User email addresses and recovery emails live exclusively in `/users/{userId}/private/{docId}` (`docId == 'contact'`), readable/writable only by the owning user or verified admin.
3. **Master Gate Parent Integrity**: Messages and memories under `/users/{userId}/companions/{companionId}/...` verify parent companion existence (`exists(/databases/$(database)/documents/users/$(userId)/companions/$(companionId))`) and path consistency (`companionId == incoming().companionId`).
4. **Anti-Bypass Beta Access**: A regular user cannot self-verify `betaAccessVerified: true` on `/users/{userId}` without atomically creating `/betaRedemptions/{codeId}_{userId}` and incrementing `/betaCodes/{codeId}.usedCount` by `+1` against a non-revoked, unexpired, under-limit code.
5. **Immutable Audit & Ownership Fields**: `ownerId`, `uid`, `authorId`, `createdAt`, `redeemedAt`, and `codeId` are immutable after creation; timestamps must equal `request.time`.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Cross-user profile read/write**: Signed-in user `user_A` reading or writing `/users/user_B`.
2. **Unverified email write**: Signed-in user with `email_verified: false` attempting `create` on `/users/{uid}`.
3. **Self-assigned beta bypass**: User `user_A` creating `/users/user_A` with `betaAccessVerified: true` without an atomic `/betaRedemptions/...` write.
4. **Shadow/ghost field injection**: User `user_A` creating `/users/user_A` with an unexpected `role: "admin"` or `isAdmin: true` key.
5. **Beta code enumeration**: Non-admin user running `list` on `/betaCodes` to scrape valid invite codes.
6. **Expired or revoked beta code redemption**: User attempting to increment `usedCount` on a `revoked: true` or expired `/betaCodes/{codeId}`.
7. **Duplicate beta code redemption**: User `user_A` attempting to overwrite `/betaRedemptions/{codeId}_user_A` or forge `/betaRedemptions/{codeId}_user_B`.
8. **Orphaned companion message**: User `user_A` writing to `/users/user_A/companions/missing_comp/messages/m1` when `missing_comp` does not exist.
9. **Path poisoning / oversized ID**: Client attempting to create a document with ID exceeding 128 chars or containing invalid characters (`../`).
10. **PII blanket read**: Authenticated non-owner `user_A` calling `get` or `list` on `/users/user_B/private/contact`.
11. **Terminal feedback state tampering**: Non-admin user updating `/feedback/{id}` from `status: "resolved"` back to `"open"`, or writing `status: "resolved"` on create.
12. **Timestamp / owner spoofing**: Client writing `createdAt` in the past or setting `ownerId: "user_B"` inside a document under `/users/user_A/...`.
