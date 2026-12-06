# Firestore Security Specification — HD Deep Research Intraday News Desk v3.1.1

## 1. Data Invariants
1. Default-deny catch-all at root (`match /{document=**} { allow read, write: if false; }`).
2. `news_intraday_calls/{callId}`:
   - Document IDs must match `^[a-zA-Z0-9_\-]+$` and `size() <= 128`.
   - Every create/update requires verified Firebase Auth (`request.auth != null && request.auth.token.email_verified == true`) and strict schema validation (`isValidNewsIntradayCall`), enforcing allowed keys (`hasOnly`), required keys (`hasAll`), string `.size()` limits, numeric bounds (`score` 0..10, `rank` 1..999), and valid enums (`side`, `status`, `source`, `impactTag`, `tag`).
   - `ownerUid` must equal `request.auth.uid` on create and remain immutable on update.
   - `tradeDate`, `symbol`, `source`, `createdAt`, `expiresAt` are immutable after creation.
   - Once a call enters a terminal status (`TARGET_HIT`, `SL_HIT`, `NOT_TRIGGERED`, `MISSED_MOVE`, `CLOSED_1515`), updates are forbidden except by verified Admin (`isAdmin()`).
   - `allow list` strictly requires `resource.data.ownerUid == request.auth.uid || isAdmin()` with zero `get()`/`exists()` inside `list` (using email-verified admin check for zero-cost rule evaluation).
3. `news_rejects/{rejectId}`:
   - Append-only audit records for verified owner/admin; immutable after creation; `ownerUid == request.auth.uid`.
4. `admins/{uid}`:
   - Strictly read-only for the matching signed-in user or admin; never client-writable (prevents privilege escalation).

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. Unauthenticated read/write to `news_intraday_calls/2026-12-07_RELIANCE`.
2. Unverified email spoofing admin email (`email_verified: false`).
3. Shadow/ghost field injection (`isAdmin: true` or `hacked: 1`) on `news_intraday_calls` create.
4. ID poisoning with 200-char or invalid-char document ID (`../admins/evil`).
5. Identity spoofing (`ownerUid: "other-user-uid"` != `request.auth.uid`).
6. Invalid status enum (`status: "HACKED"`) or score out of bounds (`score: 999`).
7. Oversized string DoS (`newsTitle` > 300 chars or `reason` > 300 chars).
8. Mutating immutable fields (`tradeDate`, `symbol`, `createdAt`, `expiresAt`, `ownerUid`) on update.
9. Re-opening a terminal call (`existing().status == "SL_HIT"` -> `incoming().status == "TARGET_HIT"`) as non-admin.
10. Blanket `list` query reading another user's documents (`resource.data.ownerUid != request.auth.uid`).
11. Self-granting admin role via `create /admins/{request.auth.uid}`.
12. Mutating an append-only `news_rejects` audit record after creation.
