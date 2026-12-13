# Draft: Port Official Baileys 7.2.x Features into Nyxcore

> **Status:** In progress (Phase 1 started)  
> **Branch:** `feat/port-official-7.2-features`  
> **Do not merge to master until reviewed and tested.**

## Goal

Bring the highest-value improvements from official `@whiskeysockets/baileys` **7.2.0 / 7.2.1** into Nyxcore while keeping all existing Nyxcore bot helpers intact (`secretStore`, games helpers, gifted buttons, diagnose, keepPresence, albums, sticker packs, etc.).

## Current state (2026-12-13)

| Package | Version |
|---------|---------|
| Official | 7.2.1 |
| Nyxcore (npm) | 1.10.1 |
| This GitHub tree | Being updated on this branch |

## Progress

### Done

- [x] **Stream error mapping** aligned with official 7.2.x  
  File: `src/Utils/generics.ts` → `getErrorCodeFromStreamError`  
  - Bare stream errors now map to `connectionLost` (408) instead of `badSession`  
  - Proper handling of `<conflict>` (replaced vs loggedOut)  
  - Code `516` maps to `loggedOut`  
  - Prevents unnecessary credential wipes on temporary connection issues

### Still pending (Phase 1)

- [ ] Retry 479 / maxMsgRetryCount correctness  
- [ ] Video + animated sticker metadata improvements  
- [ ] Offline catch-up (multiple batches)  
- [ ] Group status alignment with official native support

### Phase 2 (later)

- Native interactive / buttons node compatibility  
- Message secrets compatibility layer  
- Catalog MEX queries

### Phase 3 (later)

- Group message history  
- Calls (`baileys-voip`)  
- Newer protococktail / binary dictionary

## Rules for this branch

- Do **not** break existing Nyxcore public APIs  
- Prefer additive changes + compatibility shims  
- Keep commit messages clear  
- Nothing merges to `master` without review

---

*Updated by Grok on 2026-12-13*
