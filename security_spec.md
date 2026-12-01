# Firestore Security Specification (`the-height-xbcxw`)

## 1. Data Invariants
1. **Default Deny**: No collection outside `/admins`, `/quizzes`, `/questions`, `/questions_public`, `/question_media`, `/participants`, `/participant_access`, and `/attempts` is readable or writable.
2. **Verified Admin Google Auth**: All administrative operations (`admins`, `questions`, `participants`, quiz/question/participant/media mutations, and `attempts` list/admin override/delete) strictly mandate `request.auth != null && request.auth.token.email_verified == true` and verified Admin identity (`avaelisabeth20@gmail.com` or `/admins/{uid}`). Participants do NOT use Google Sign-In.
3. **Admin Isolation & Key Protection**: Full questions (`/questions/{questionId}` with `correctAnswer`) and participant credentials (`/participants/{participantId}` with `password`) are strictly accessible only to `isAdmin()`.
4. **Zero-Trust Credential Lookup**: `/participant_access/{credHash}` disables `allow list: if false` so accounts cannot be enumerated, allowing only `get` by 64-char SHA-256 hash of `LOGIN_ID:PASSWORD` without storing any plaintext password.
5. **Relational Attempt Ownership & Lifecycle**:
   - An `/attempts/{attemptId}` document cannot exist without an existing `/quizzes/{quizId}` document.
   - `id`, `ownerUid`, `participantId`, `quizId`, `credHash` (when present), and `createdAt` are immutable after creation.
   - Participant creation mandates valid SHA-256 `credHash` matching an active `/participant_access/{credHash}` document (`participantId`, `quizId`, `isActiveQuiz == true`), `id == participantId + '__' + quizId`, `ownerUid == 'participant_' + participantId`, `status == 'in_progress'`, `currentLevel == 1`, `totalScore == 0`, `violations == 0`, `identitySubmitted == false`, `quizStarted == false`.
   - `allow list` on `/attempts` is restricted strictly to `isAdmin()`, preventing cross-participant enumeration.
   - Participant updates are action-partitioned (`submitIdentity`, `startQuiz`, `saveDraft`, `recordViolation`, `submitLevel`) using `affectedKeys().hasOnly(...)` and `isValidAttempt(incoming())`.
   - Once `status` reaches `'completed'` or `'stopped_at_level'`, terminal state locking blocks any subsequent non-admin update.
6. **Temporal & Volumetric Integrity**: All `createdAt`/`updatedAt` timestamps must equal `request.time`. All document IDs match `^[a-zA-Z0-9_-]{1,128}$` and all strings/lists enforce strict `.size()` bounds.

## 2. The "Dirty Dozen" Attack Payloads
1. **Shadow Update / Ghost Field**: Adding `isAdmin: true` or `extraField: "hack"` to an `attempts` create/update or `quizzes` write -> must fail `keys().hasOnly(...)` / `affectedKeys().hasOnly(...)`.
2. **Email Spoofing**: Token has `email: "avaelisabeth20@gmail.com"` with `email_verified: false` -> must fail `isVerified()` (`isAdmin()`).
3. **PII / Password Blanket Get**: Unauthenticated or non-admin user attempts `get` or `list` on `/participants/{participantId}` -> must fail `isAdmin()`.
4. **Answer Key Exposure**: Unauthenticated or non-admin user attempts `get` or `list` on `/questions/{questionId}` -> must fail `isAdmin()`.
5. **Credential Enumeration**: Unauthenticated user attempts `list` on `/participant_access` -> must fail `allow list: if false`.
6. **Query Trust List Bypass**: Unauthenticated user lists `/quizzes` where `isActive == false` or `/questions_public` where `isActiveQuiz == false` -> must fail `resource.data.isActive == true` / `resource.data.isActiveQuiz == true`.
7. **Attempt Enumeration**: Unauthenticated user attempts `list` on `/attempts` -> must fail `isAdmin()`.
8. **Identity & Credential Spoofing on Attempt Create**: Unauthenticated user creates `/attempts/{attemptId}` with a forged `participantId`, fake `credHash`, or `totalScore: 999` -> must fail `get(/participant_access/$(incoming().credHash))` relational checks and `totalScore == 0`.
9. **Terminal State Shortcutting / Re-open**: Student attempts to update an `attempts` doc whose `status == 'completed'` back to `'in_progress'` or overwrite `levelScores` -> must fail `existing().status == 'in_progress'`.
10. **Level Skip State Shortcutting**: Student on `currentLevel == 1` jumps directly to `currentLevel == 3` in a single `submitLevel` update -> must fail `incoming().currentLevel <= existing().currentLevel + 1`.
11. **Resource / ID Poisoning**: Creating `/attempts/<150-char-invalid-id>` or `questionText` > 12000 chars -> must fail `isValidId()` / string `.size()` checks.
12. **Value Poisoning & Client Timestamp Forgery**: Student updates `updatedAt` to a client-supplied past timestamp instead of `request.time`, or injects a string into `totalScore` -> must fail `isValidAttempt()` and `incoming().updatedAt == request.time`.
