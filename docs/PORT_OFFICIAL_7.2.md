# Porting official Baileys 7.2.x into Nyxcore

Status as of 1.11.0. Official 7.1.0+ moved its code into a monorepo (`packages/baileys/src`) and rewrote parts of
the core (libsignal, auth state, retry and offline handling). About 7,000 lines differ from 7.0.2 in the core files,
so it is ported piece by piece, only where a piece stands on its own.

## Ported

| Item | Where | Notes |
|------|-------|-------|
| Stream error mapping | `src/Utils/generics.ts` | A bare stream error is `connectionLost` (408), not `badSession` (500); `<conflict type="replaced">` is `connectionReplaced`; other conflicts and code 516 are `loggedOut`. Same as official 7.2.1. |
| Animated WebP detection | `src/Utils/webp-animated.ts` | `isAnimatedWebp`, `isAnimatedWebpFile`. Used by `sendSoundSticker`. |
| Stickers with sound | `src/Socket/nyx/soundSticker.ts`, `WAProto` | `audioStickerMessage` unwrapped, protocol fields added, send and download helpers. Sending is experimental. |
| 7.0.1 / 7.0.2 security fixes | many | 1.8.0 |

## Not ported (needs deeper work)

1. **Video metadata (`getVideoMetadata`)**: depends on official `audio-duration` (about 585 lines of MP4 box parsing). Needs the whole module.
2. **Retry resends (no more 479) and `maxMsgRetryCount`**: lives in the retry manager inside `messages-recv`. Our fork already moved the retry request off the shared message queue (1.10.1).
3. **Offline catch-up in batches**: our fork has `offlineMaxAgeMs` (1.10.0). Official's version changed the history and sync path.
4. **Native group status flag**: we already have `src/Socket/nyx/groupStatus.ts`. Aligning needs the send and receive paths reviewed together.
5. **Calls (`baileys-voip`)**: a separate package.
6. **SQLite auth, new libsignal workspace**: the 2.0 job.

Keep the Nyxcore-only APIs untouched: `secretStore`, games helpers, button helpers, `diagnose`.
