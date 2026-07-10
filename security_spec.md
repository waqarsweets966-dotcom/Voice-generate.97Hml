# Security Specification: EchoFlow AI Text-to-Speech Studio

This specification document outlines the security invariants, threat models, and validation patterns for EchoFlow AI's Firestore database.

## 1. Zero-Trust Data Invariants

1. **Owner-Only Read/Write Isolation**: All documents inside the `saved_tracks` collection must strictly belong to the authenticated user who created them. No user can read, list, update, or delete another user's saved track.
2. **Strict Document Schema Validation**:
    - Every saved track must contain valid, non-empty fields: `id`, `userId`, `title`, and `mode`.
    - `id` and `userId` must have a length limit under 128 characters and match `^[a-zA-Z0-9_\-]+$`.
    - `title` must be a string of size $\le$ 100 characters.
    - `mode` must be either exactly `"paragraph"` or `"dialogue"`.
    - `selectedVoice` and `selectedEmotion` must be validated for allowed enumerations.
    - `speed` must be a number representing rate offsets.
    - `pitch` must be a number representing pitch Hz.
    - `paragraphText` must be a string of size $\le$ 5000 characters.
    - `selectedSoundscapeId` must be a string of size $\le$ 50 characters.
    - `musicVolume` must be a number between 0 and 1.
3. **Temporal Consistency**: `createdAt` must match `request.time` exactly on document creation, and `updatedAt` must match `request.time` exactly on update. These fields cannot be spoofed using client clocks.
4. **Identity Verification**: The `userId` in the document body must match the authenticated user's `request.auth.uid`. No impersonation is permitted.

---

## 2. The "Dirty Dozen" Threat Payloads

Below are twelve malicious payloads designed to attempt privilege escalation, spoofing, or data corruption, which our Firestore rules must securely block.

### Threat 1: Identity Spoofing (Owner Hijacking on Create)
An attacker attempts to create a track with `userId` set to a victim's UID.
```json
{
  "id": "malicious_track_1",
  "userId": "victim_user_123",
  "title": "Hack Track",
  "mode": "paragraph",
  "selectedSoundscapeId": "none",
  "musicVolume": 0.5
}
```
*Expected Result:* `PERMISSION_DENIED` (auth.uid must match userId).

### Threat 2: Schema Injection (Shadow Field Attack)
An attacker tries to save extra fields (`isAdmin: true`, `isPremium: true`) to escalates privileges.
```json
{
  "id": "shadow_track_1",
  "userId": "attacker_user_456",
  "title": "Hack Track",
  "mode": "paragraph",
  "selectedSoundscapeId": "none",
  "musicVolume": 0.5,
  "isAdmin": true,
  "isPremium": true
}
```
*Expected Result:* `PERMISSION_DENIED` (Strict schema key and size checking).

### Threat 3: Volumetric Flood Attack (Resource Exhaustion)
An attacker tries to upload a huge paragraph text (e.g., 20MB) to consume database space and cause client-side crash.
```json
{
  "id": "flood_track_1",
  "userId": "attacker_user_456",
  "title": "Flooder",
  "mode": "paragraph",
  "paragraphText": "...[10MB of generated text]...",
  "selectedSoundscapeId": "none",
  "musicVolume": 0.5
}
```
*Expected Result:* `PERMISSION_DENIED` (`paragraphText.size() <= 5000` validation).

### Threat 4: Status / Mode Poisoning (Invalid Enumeration)
An attacker attempts to set an illegal mode that causes server-side parsing bugs.
```json
{
  "id": "poison_track_1",
  "userId": "attacker_user_456",
  "title": "Nasty Script",
  "mode": "malicious_exploit_mode",
  "selectedSoundscapeId": "none",
  "musicVolume": 0.5
}
```
*Expected Result:* `PERMISSION_DENIED` (mode must be "paragraph" or "dialogue").

### Threat 5: Timeline Poisoning (Client Timestamp Spoofing)
An attacker attempts to set a custom timestamp in the past or future.
```json
{
  "id": "time_track_1",
  "userId": "attacker_user_456",
  "title": "Past Track",
  "mode": "paragraph",
  "selectedSoundscapeId": "none",
  "musicVolume": 0.5,
  "createdAt": "2020-01-01T00:00:00Z"
}
```
*Expected Result:* `PERMISSION_DENIED` (createdAt must match `request.time`).

### Threat 6: Cross-User List / Query Scrape (Privacy Leak)
An attacker attempts a blank collection list query to fetch other users' scripts.
```json
// Query with no where clause for ownerId / userId
db.collection("saved_tracks").get()
```
*Expected Result:* `PERMISSION_DENIED` (Rule enforces list boundaries matching userId).

### Threat 7: Owner Tampering on Update (Orphaned Projects)
An attacker attempts to transfer ownership of a script to someone else.
```json
// Original has userId: "attacker_user_456"
// Update payload:
{
  "userId": "another_victim_789"
}
```
*Expected Result:* `PERMISSION_DENIED` (userId is immutable).

### Threat 8: ID Poisoning (Junk/Large ID characters)
An attacker attempts to write to a document with an extremely large ID string to overflow indexes.
```json
// Path: /saved_tracks/some-extremely-large-id-over-1000-characters-intended-to-exhaust-resource-limits...
```
*Expected Result:* `PERMISSION_DENIED` (`isValidId(trackId)` size limit check).

### Threat 9: Negative/OutOfBounds Audio Values
An attacker sets speed/pitch/volume out of normal boundaries to crash browser synthesis.
```json
{
  "id": "out_of_bounds_1",
  "userId": "attacker_user_456",
  "title": "Loud Track",
  "mode": "paragraph",
  "musicVolume": 1000.0,
  "selectedSoundscapeId": "none"
}
```
*Expected Result:* `PERMISSION_DENIED` (Volume must be between 0.0 and 1.0).

### Threat 10: Anonymous Read Violation (Unauthenticated access)
An unauthenticated guest client attempts to view a private project script.
```json
// Request without firebase auth token
db.collection("saved_tracks").doc("some_track_id").get()
```
*Expected Result:* `PERMISSION_DENIED` (SignedIn check).

### Threat 11: Cross-User Deletion (Malicious Sabotage)
A signed-in user tries to delete another user's saved track.
```json
// Request from attacker_user_456
db.collection("saved_tracks").doc("victim_track_id").delete()
```
*Expected Result:* `PERMISSION_DENIED` (Owner check).

### Threat 12: Invalid Emotion Selection
An attacker injects an unsupported emotion code.
```json
{
  "id": "emotion_poison_1",
  "userId": "attacker_user_456",
  "title": "Confused",
  "mode": "paragraph",
  "selectedEmotion": "confused_and_angry_exploit",
  "selectedSoundscapeId": "none",
  "musicVolume": 0.5
}
```
*Expected Result:* `PERMISSION_DENIED` (selectedEmotion must be in whitelisted enum).

---

## 3. Security Verification Test Suite Blueprint

This script represents our architectural verification blueprint (`firestore.rules.test.ts`) that guarantees the above threats fail securely.

```typescript
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";

describe("EchoFlow Studio Firestore Security Rules", () => {
  let testEnv;

  before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: "gen-lang-client-0699590753",
      firestore: {
        rules: require("fs").readFileSync("firestore.rules", "utf8"),
      },
    });
  });

  after(async () => {
    await testEnv.cleanup();
  });

  it("Threat 1: blocks identity spoofing on create", async () => {
    const context = testEnv.authenticatedContext("attacker_uid");
    const db = context.firestore();
    const maliciousDoc = db.collection("saved_tracks").doc("track_1");
    await assertFails(maliciousDoc.set({
      id: "track_1",
      userId: "victim_uid",
      title: "Hijacked Track",
      mode: "paragraph",
      selectedSoundscapeId: "none",
      musicVolume: 0.5,
      createdAt: new Date()
    }));
  });

  it("Threat 6: blocks blank lists to scrape other users files", async () => {
    const context = testEnv.authenticatedContext("attacker_uid");
    const db = context.firestore();
    await assertFails(db.collection("saved_tracks").get());
  });
});
```
