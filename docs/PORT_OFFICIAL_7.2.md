# Draft: Port Official Baileys 7.2.x Features into Nyxcore

> **Status:** Phase 1 in progress  
> **Branch:** `feat/port-official-7.2-features`  
> **Do not merge to master until reviewed and tested.**

## Goal

Bring the highest-value improvements from official `@whiskeysockets/baileys` **7.2.0 / 7.2.1** into Nyxcore while keeping all existing Nyxcore bot helpers intact.

## Progress (2026-12-13)

### Done on this branch

| Item | File(s) | Notes |
|------|---------|-------|
| Stream error mapping | `src/Utils/generics.ts` | Bare stream errors → `connectionLost` (408), conflict/516 handled correctly |
| Animated WebP detection | `src/Utils/webp-animated.ts` | `isAnimatedWebp` + `isAnimatedWebpFile` (WA Web compatible) |
| Port plan | `docs/PORT_OFFICIAL_7.2.md` | This file |

### Still pending — needs deeper integration

These cannot be safely half-copied because official restructured large parts of the stack:

1. **Full video metadata (`getVideoMetadata`)**  
   Depends on official `audio-duration.js` (~585 lines of low-level MP4 box parsing).  
   Copying only the top function will break. Needs the whole module or a dependency strategy.

2. **Retry 479 / encrypt-once + maxMsgRetryCount**  
   Lives deep inside `messages-recv` + retry manager. Official and this GitHub tree have diverged; blind patch risks breaking existing retry behaviour.

3. **Offline catch-up (multiple batches)**  
   Same — history/sync path in `messages-recv` has changed a lot in 7.2.x.

4. **Group status native alignment**  
   Nyxcore already has good helpers in `src/Socket/nyx/groupStatus.ts`.  
   Official now has native `groupStatus: true` / statusKind. Full alignment needs send + recv path review together.

5. **Calls (`baileys-voip`)**  
   Separate package. Out of scope for this branch until core is stable.

## Honest constraint

The **published** npm package (`@nyxcore/nyxcorebailey@1.10.1`) is **ahead** of this GitHub repository.  
Large ports of official 7.2.x should ideally start from the latest published source, or the published tree should be synced into GitHub first. Otherwise we keep fighting version skew.

## Recommended next steps for Claude / owner

1. Sync latest 1.10.1 published source into this repo (or open the real source of truth).  
2. Then finish Phase 1 items that need deep `messages-recv` / media module work.  
3. Keep Nyxcore-specific APIs (`secretStore`, games, gifted buttons, diagnose) untouched.

---

*Updated by Grok — 2026-12-13*
