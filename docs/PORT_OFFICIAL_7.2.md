# Draft: Port Official Baileys 7.2.x Features into Nyxcore

> **Status:** Draft for Claude review  
> **Branch:** `feat/port-official-7.2-features`  
> **Do not merge to master until reviewed and tested.**

## Goal

Bring the highest-value improvements from official `@whiskeysockets/baileys` **7.2.0 / 7.2.1** into Nyxcore while keeping all existing Nyxcore bot helpers intact (`secretStore`, games helpers, gifted buttons, diagnose, keepPresence, albums, sticker packs, etc.).

## Current state (2026-12-13)

| Package | Version |
|---------|---------|
| Official | 7.2.1 |
| Nyxcore (npm) | 1.10.1 |
| This GitHub tree | Behind npm (last major push ~Nov 6) |

**Important note for Claude:**  
The published npm package (`@nyxcore/nyxcorebailey@1.10.1`) is ahead of this GitHub repository. Before large code ports, we should either:
1. Sync the latest published source into this repo, or
2. Work from the published package and only push the delta here.

## Phase 1 — High priority (safe + high impact)

These are the changes that give the biggest stability and feature wins with the lowest risk of breaking existing Nyxcore helpers.

### 1. Stream error mapping (official #3013)

Official now maps stream errors the same way WhatsApp Web does:

- Stream error with no code and no `<conflict>` → **408** (`connectionLost`) instead of 500 (`badSession`)
- `<conflict>` (other than `replaced`) and code `516` → **401** (`loggedOut`)

**Why it matters:** Prevents apps from wiping credentials on temporary connection issues.

**Files likely involved:**
- `src/Socket/socket.ts`
- `src/Utils/generics.ts` (or wherever `DisconnectReason` / status mapping lives)

### 2. Retry receipt fix (479) — official 7.2.1

- Encrypt retry resends **only once** (previously some paths double-encrypted → server returned 479)
- Charge `maxMsgRetryCount` correctly (once per accepted id)

**Files:**
- `src/Socket/messages-recv.ts`
- `src/Utils/message-retry-manager.ts` (or equivalent)
- `src/Utils/process-message.ts`

### 3. Video + animated sticker metadata

- Auto-extract `seconds`, `width`, `height` from MP4 when not provided
- Detect `isAnimated` from WebP the same way WhatsApp Web does
- Remove reliance on `music-metadata` where possible (official now reads headers directly)

**Files:**
- `src/Utils/messages-media.ts`
- `src/Socket/messages-send.ts`

### 4. Offline catch-up improvement

Official fixed the limit of only fetching one batch of ~100 offline messages. It now keeps requesting the next batch until the server signals completion.

**Files:**
- `src/Socket/messages-recv.ts`
- Related history / sync handlers

### 5. Group Status alignment

Official now has native `groupStatus: true` support and proper `statusKind` (`personal` | `group` | `channel`).

Nyxcore already has helpers in `src/Socket/nyx/groupStatus.ts` and `status.ts`.  
Goal: keep the convenient Nyxcore API, but make the underlying stanza / event handling match official so both stay compatible.

## Phase 2 — Medium priority

6. **Native interactive messages / buttons**  
   Official now correctly adds the `<biz>` node. Keep Nyxcore gifted-button helpers, but ensure they produce the same node structure.

7. **Message secrets compatibility layer**  
   Official stores secrets under `message-secret` in the auth key store.  
   Keep Nyxcore `secretStore` (it is better for bots) and add a thin compatibility layer so both systems can coexist.

8. **Catalog queries (MEX)**  
   Switch `getCatalog` / `getCollections` to the MEX queries official uses (fixes 408 timeouts).

## Phase 3 — Larger / later

9. Group message history (`sendGroupHistory`, `importGroupHistoryBundle`, etc.)
10. Voice / video calls via `baileys-voip` (separate package — careful integration)
11. Newer `protococktail` / binary dictionary updates (only when needed)

## Rules for this branch

- **Do not** break existing Nyxcore public APIs (`waitForReply`, `animate`, `sendQuiz`, `diagnose`, `secretStore`, etc.)
- Prefer additive changes + compatibility shims over rewrites
- Every Phase 1 change should be testable in isolation
- Keep commit messages clear and reference the official PR / issue where possible

## Next steps for Claude

1. Review this plan.
2. Decide whether we first need to sync the latest published 1.10.1 source into this repo.
3. Approve starting Phase 1 implementations on this branch.
4. After Phase 1 is solid, open a proper PR for final review before any merge to master.

---

*Draft created by Grok on 2026-12-13 for Claude review.*
