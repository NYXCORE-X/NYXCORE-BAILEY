# 1.17.8 (NYXCORE)

- fix: statuses reach everyone in `statusJidList` (ported from official Baileys 7.3.1, PR #3277). The list is cleaned before the device lookup: device suffixes are stripped, each phone number is swapped for the LID WhatsApp knows for it, and every person is listed once, so each of their devices gets exactly one copy. A missing or empty `statusJidList` now logs a warning ("nobody will see this status") instead of failing silently.

# 1.17.7 (NYXCORE)

- feat: from official Baileys 7.3.0: `sendMessage(jid, { requestLocation: true })`, `pollVote` and `eventResponse` through `sendMessage` (poll votes and event answers now carry the `<meta>` marker, also on a retry), `keep` / `unkeep`, group admin reports (`groupAllowAdminReports`, `groupReportMessageToAdmins`, `groupFetchAdminReports`) and `allowAdminReports` / `suspended` in the group metadata.
- fix: AES-GCM data shorter than its tag is refused, `BufferJSON.reviver` no longer turns objects keyed by phone numbers into a Buffer, registration ids use WhatsApp Web's range (1..16380), default WhatsApp Web version 2.3000.1060042243.
- proto: `requestLocationMessage` added to `Message`.

# 1.17.6 (NYXCORE)

- feat: WhatsApp's own scheduled messages (ported from official Baileys 7.2.4). `sendMessage(jid, content, { scheduledTimestamp })` (a Date or unix seconds) makes WhatsApp keep the message and post it at the time, even while the bot is off. `unscheduleMessage(jid, key)` cancels one before it is posted. Text or one image/video in private chats and groups. New `scheduledMessageCache` option/property, `conditionalRevealMessage` and `MESSAGE_UNSCHEDULE` in the protobuf, and the crypto helpers in `Utils/scheduled-messages`. Receiving (showing a revealed message at post time) comes in a later version; the bot-side `scheduleMessage` is unchanged.

# 1.17.5 (NYXCORE)

- fix: `newsletterMetadata` no longer fails when WhatsApp answers in a binary format that cannot be read (seen for channel links). The channel id is found inside the answer and returned as `{ id, unreadable: true }`, so `.channelcmd`-style code can still follow or listen on the channel. The error from other w:mex calls now carries `data.newsletterIds`.

# 1.17.4 (NYXCORE)

- fix: channel and other w:mex lookups (`newsletterMetadata`, follow, mute ...) no longer fail with `Unexpected token ... is not valid JSON` when WhatsApp puts a stray byte in front of the answer. The JSON is cut out of the text. When there is no JSON at all, the error now says what came back (`WhatsApp answered in a format Bailey cannot read: ...`, with `error.data.preview`).

# 1.17.3 (NYXCORE)

- feat: scheduled messages for private chats, groups and channels. `scheduleMessage(jid, content, when, opts?)` (`when` is a Date, epoch ms, a delay like `"10m"` or a date string), `listScheduled(jid?)`, `cancelScheduled(id)`, `cancelAllScheduled(jid?)`, and `setScheduleStore(store, { missed? })` with the ready-made `makeJsonFileScheduleStore(path)` so waiting messages survive a restart. Default window is 1 second to 14 days, failed sends are retried. It is bot-side: WhatsApp's own scheduling keeps the message on its servers and its format is not public, so messages only go out while the bot runs.
- feat: `parseDelay("1d12h")` and `resolveScheduleTime(when)` are exported.
- docs: the Remind me, Cancel reminder and Open page (webview) buttons are drawn on Android only, not on iPhone.

# 1.17.2 (NYXCORE)

- feat: view-once TEXT. `sendViewOnceText(jid, text, { quoted?, mentions?, wrap? })` sends a text that can be opened once, and `sendMessage(jid, { text, viewOnce: true })` now sets the text's own `viewOnce` flag as well as the wrapper. `getViewOnceText(message)` reads one that someone sent. Experimental: the feature is still reaching phones.

# 1.17.1 (NYXCORE)

- fix: with `fallbackText`, a link / copy / call line no longer gets a second emoji when the button text already starts with one (`🔗 🔗 Open` is now `🔗 Open`).

# 1.17.0 (NYXCORE)

- feat: `askButtons` and the new `sendConfirm(jid, { text, yes?, no? })` also accept a TYPED answer (the number, the button text or the id). WhatsApp greys out quick replies and lists on a message the same account sent, so the bot's own phone could never tap them. Typed answers turn on by themselves when the question is asked in reply to the bot's own account, or with `{ typed: true }`. The choices are numbered under the text and it says "Reply with the number."
- feat: new button kinds: `{ text, reminder: id }` (Remind me), `{ text, cancelReminder: id }`, `{ text, webview: 'https://...' }` (opens a page inside WhatsApp, experimental), and a raw `{ name, buttonParamsJson }` for any other native-flow button.
- feat: `buttonChoices(buttons)` lists every answer a set of buttons can give, in order.
- change: with `fallbackText`, answers are numbered and links, copy and call buttons are listed with their value (`🔗 Site: https://...`).
- fix: `askButtons` now waits with `waitForMessage`, so a person who may answer is checked properly (also in groups with LIDs).

# 1.16.0 (NYXCORE)

- feat: our own interactive buttons. `sendButtons(jid, { text, title?, footer?, image?|video?|document?, buttons, fallbackText? })` sends quick-reply, link, copy, call and location buttons. `sendList(jid, { text, buttonText, sections })` sends a pick list. `askButtons(jid, options, { from, timeout })` sends the buttons and waits for the tap, ignoring taps that belong to other messages.
- feat: `parseButtonReply(message)` reads a tapped button or list row from any incoming message (legacy buttons, templates, lists and interactive replies) and returns `{ id, text, kind }`, or null.
- feat: `interactiveButton(button)` builds one native-flow button, if you want to assemble a message yourself.
- note: buttons are sent as a native-flow message with the `<biz>` routing node. Which phones draw them is up to WhatsApp, so `fallbackText: true` also writes the choices under the text.

# 1.15.1 (NYXCORE)

- fix: every slide card now carries `messageVersion: 1` on its native flow, like WhatsApp Web expects.
- docs: `sendSlides` says plainly who can see the carousel. WhatsApp renders it on WhatsApp Web / Desktop and may on Android, but it is reported to show only the text on iPhone. Use `mode: 'album'` for iPhone viewers.

# 1.15.0 (NYXCORE)

- feat: `sendLiveTicker(jid, () => text, { intervalMs, rounds, finalText })`. One message that edits itself with fresh text (prices, scores, a countdown). Updates are at least 2 s apart, repeats are skipped and it stops after 3 failed updates. Returns `{ message, stop, done }`.
- feat: `sendTimedMessage(jid, content, seconds)`. Sends a message and deletes it for everyone after 1 to 86400 seconds. Returns `{ message, cancel, deleteNow }`. Timers are lost when the bot restarts.
- feat: `sendPollGame(jid, questions, { seconds })`. A quiz played with polls: one poll per question, a right answer earns 1000 points that fall to 100 as time runs out, the answer is revealed after each question and a leaderboard closes the game. Returns `{ scores, ranking }`.
- feat: `sendSlideshowSticker(jid, images, { ms, audio })` and `makeSlideshowSticker(images)`. 2 to 8 pictures as ONE animated sticker (needs ffmpeg), kept under WhatsApp's 500 KB limit. Give it `audio` to make it a sound sticker.
- feat: slides in `sendSlides` take an `audio` clip (Buffer or `{ url }`), sent in the footer of the card. Experimental: not confirmed on every account type.
- feat: `getCallManager()` loads the optional `baileys-voip` package for voice and video calls (`npm i baileys-voip node-datachannel`, ffmpeg on the PATH) and hands it this socket. The package is not bundled and was not tested with this fork yet.

# 1.14.0 (NYXCORE)

- feat: picture slides. `sendSlides(jid, slides, { text, footer, mode })` sends 2 to 10 pictures as one swipeable carousel. Each slide is `{ image, title?, caption?, footer?, buttons? }`, and a button is a link `{ text, url }`, a copy button `{ text, copy }` or a quick reply `{ text, id }`. `mode: 'album'` sends the same pictures as the normal grouped album instead (this one works on every account).
- fix: the `<biz>` routing node is now also added for carousels, so people other than the sender can see them.
- note: carousels are built from the official interactive-message protocol and are not confirmed on every account type. If a carousel does not show for the other person, use `mode: 'album'`.

# 1.13.0 (NYXCORE)

Ported from official Baileys 7.2.2 to 7.2.4.

- security: checked GHSA-gr39-hf76-ppfv (a LID to phone number mapping could be poisoned through the unauthenticated `caller_pn` of a call offer). This version is **not affected**: it never wrote a mapping from a call offer, so there was nothing to remove. A regression test now guards it, so the mapping can never be written from an offer.
- fix: retries. The retry limit (`maxMsgRetryCount`) is now checked and counted in one step under a per-message lock, so two retries of the same message at the same time can no longer both pass it. A counter that reached the limit is kept until it expires (it used to be cleared, so the same message could start a new round of retries). The count is restored from `msgRetryCounterCache` after a reconnect, a cache that already holds the limit stops the retry, and a stanza without a participant no longer shares one "undefined" counter with all the others.
- feat: "Restricted chat" messages (`unavailable type="sender_drop"`) are emitted as a stub with the reason in `messageStubParameters[1]`. They are acknowledged straight away, and the phone is no longer asked to resend them (it never answers).
- fix: the parent message of an album (`sendAlbum`) is sent with `mediatype="collection"`, which the app needs to group an album in groups.
- feat: the duration of audio (Ogg Opus/Vorbis/FLAC, MP4/M4A, MP3, AAC, WAV, AMR, FLAC) is read from the file headers by a small built-in reader instead of `music-metadata`, which had open advisories (MP4 trun heap exhaustion, AIFF unbounded allocation, DSDIFF crash). Reads are bounded and malformed files give `undefined`. `music-metadata` is no longer imported; it can be removed from `package.json` with `yarn remove music-metadata`.
- feat: a video sent without `seconds`, `width` or `height` gets them read from its MP4 headers (no ffmpeg needed), so the recipient sees the duration and the right bubble shape before it downloads. New option `seconds` on video messages.

# 1.12.0 (NYXCORE)

- feat: chat themes. `setChatTheme(jid, { wallpaper, colorSchemeId })` and `clearChatTheme(jid)` change the colour or wallpaper of a chat. WhatsApp shares a chat's theme with the other person, so it is sent as a protocol message (`ProtocolMessage.chatThemeSetting`) the way the official client does it. Wallpapers: `{ type: 'image', image: Buffer }` (your own picture, uploaded for you), `{ type: 'solid', light: '#1f6feb', dark?, doodle? }`, `{ type: 'default' }`, `{ type: 'stock', id }` (WhatsApp's own) and `{ type: 'animated', id }`.
- feat: protocol definitions know `Message.ChatThemeSetting` and its wallpaper messages. The encoded bytes were checked against the official 7.2.1 definitions and are identical.
- Sending a theme is new and experimental: it follows the official protocol, but it has not been confirmed on every account.

# 1.11.1 (NYXCORE)

- fix: "Media upload failed on all hosts" now says why. The error lists each host and its reason (for example `ECONNRESET`, a timeout, or a rejected token) and carries them in `error.data.failures`. The message still starts with the same words, so code that matches it keeps working.
- fix: a media upload now gets a second pass before it gives up. After a pause it asks WhatsApp for a fresh upload token and tries the hosts again. Right after a (re)connect the first try could fail for a moment, which made the first pictures, videos and files fail for a few minutes after every restart.

# 1.11.0 (NYXCORE)

- fix: stream errors are mapped the way official 7.2.1 does it. A bare `<stream:error>` is now `connectionLost` (408) instead of `badSession` (500), so apps no longer treat a temporary drop as a broken session. `<conflict type="replaced">` is `connectionReplaced`; other conflicts and code 516 are `loggedOut`.
- feat: `isAnimatedWebp` / `isAnimatedWebpFile` (same check as WhatsApp Web), used to flag animated sound stickers.
- feat: stickers with sound. WhatsApp sends them as `audioStickerMessage`, a wrapper around a sticker that carries an audio clip. They are now unwrapped like the other wrappers, so they show up as normal stickers (with the sound at `stickerMessage.audioMessage`) instead of an unknown message with no media. Mirrors upstream Baileys 7.2.1.
- feat: protocol definitions know the sound sticker fields (`Message.audioStickerMessage`, `StickerMessage.audioMessage`).
- feat: helpers `sendSoundSticker(jid, { sticker, audio })`, `downloadSoundStickerAudio(message)`, `getSoundSticker(message)` and `isSoundSticker(message)`. Sending is new and experimental: WhatsApp has not confirmed the format for linked devices.

# 1.10.1 (NYXCORE)

- fix: a message that fails to decrypt no longer holds up every message behind it. The retry request to WhatsApp (prekeys, network round trip and delay) now runs outside the shared message queue. Before, a pile of undecryptable messages (a session moved to a new host, a DM with a broken session) made the whole bot wait, so replies came late or not at all. At most 100 retry requests wait at once; beyond that the message is just acknowledged.

# 1.10.0 (NYXCORE)

- feat: `offlineMaxAgeMs` socket option. After a long outage WhatsApp re-sends every message queued while offline, and decrypting thousands of them made the bot unresponsive for a long time. With this set (for example `10 * 60_000`), queued messages older than that are acknowledged without decrypting, so the connection is ready quickly. Default is 0 (keep everything), so nothing changes unless you set it.

# 1.9.0 (NYXCORE)

- feat: `votePoll(pollMessage, options)` votes in a poll from this account (`encryptPollVote` is the new opposite of `decryptPollVote`).
- feat: `pollResults(pollId)` keeps a live tally from the socket's `poll.vote` event (latest vote of each voter, removed votes dropped).
- feat: `requestPayment(jid, { amount, currency, note })` sends a payment request (shown only where WhatsApp payments exist).
- feat: `deleteGroupStatus(groupJid, key)` and `groupStatusInfo(msg)` for group statuses.
- feat: `postStatusWithMentions(content, mentions)` posts a status that mentions people.

# 1.8.0 (NYXCORE)

- security: synced with official Baileys 7.0.1 and 7.0.2 security releases (applied on top of this fork, nothing of NYXCORE removed):
  - Noise handshake now verifies the full certificate chain and rejects undecodable certificate details.
  - Media downloads validate the URL and check the media MAC; credential headers are dropped on cross-host redirects.
  - Link previews only fetch public addresses, check addresses at connect time, follow redirects safely and decode bodies only for 2xx responses.
  - A stanza handler that throws no longer stops the socket; retry receipts are only answered for messages we sent.
  - Sender key distribution group ids are validated; libsignal session entries are redacted in logs; `Curve.verify` returns its result.
  - The `<status>` stanza is handled and acknowledged.
- chore: dependencies bumped (libsignal ^6.0.1, protobufjs ^7.6.5, ws ^8.21.0, music-metadata ^11.16.0, link-preview-js 3 or 4).
- not ported on purpose: the 7.1.0 monorepo rewrite (new libsignal workspace, SQLite auth state, new core package). It changes the install and build layout, so it needs its own careful release. Your multi-file auth state and NYXCORE helpers stay as they are.

# 1.7.0 (NYXCORE)

- feat: `getReconnectPlan(code, attempt)` tells an app what to do after a close (401/403/419 stop, 408 and 503 back off, 428 quick retry, 500 clears the session on the 3rd time, 515 restart now).
- feat: `fetchLatestBaileysVersion` is harder to break: two sources, 8 second timeout, 10 minute cache, finds the version anywhere in the file and falls back to the bundled version.
- feat: `startDeafWatch({ quietMs, onDeaf })` detects a connected session that stopped receiving messages and emits `nyx.deaf`.
- feat: `humanSend(jid, content)` anti-ban send queue: minimum gap + jitter, typing indicator, per-chat limit. `ANTI_BAN_TIPS` has the warm-up advice.
- feat: `starMessage`, `unstarMessage`, `labelChat`, `unlabelChat`; `muteChat(jid, 'always')`.
- note: socket-close memory cleanup, the protocolMessage spoofing guard and the LID/Signal code already match official Baileys 7.0.0.

# 1.6.6 (NYXCORE)

- chore: synced with official Baileys 7.0.0 (2026-12-01). Already identical in this fork: the protocolMessage spoofing guard (fake history-sync / app-state-key-share / LID-mapping / PDO responses from other people are dropped), the Signal/LID/event-buffer code, and the REVOKE / MESSAGE_EDIT / ephemeral handling.
- fix: media on `a.whatsapp.net` (stickers, voice notes, images) now downloads from the default media host using `directPath`. The old host does not resolve, so those downloads failed.
- chore: WhatsApp Web version updated to 2.3000.1056491763.

# 1.6.5 (NYXCORE)

- fix: console flood of `Failed to decrypt message with any known session...`. When a paired session sat idle for a long time before the bot started, every queued old message printed its own libsignal error line. Bailey now hides those lines and prints one summary instead: `N old messages could not be decrypted (the session was idle for a while) - skipped.`

# 1.6.4 (NYXCORE)

- feat: new `view-once.unavailable` event. WhatsApp does not send the content of a view-once message to linked devices; it sends an empty "unavailable" notice. The event gives you the key, time and sender so a bot can show a notice instead of silently seeing nothing.
- feat: `viewOnceResend` socket option (default `false`). When `true`, Bailey also asks the phone to resend a withheld view-once message; if the phone answers, it arrives through `messages.upsert`.

# 1.6.3 (NYXCORE)

- fix: the npm / GitHub links now point to the real repository (NYXCORE-X/NYXCORE-BAILEY). `homepage`, `repository` (with type) and `bugs` were wrong, which also breaks npm provenance.
- feat: `sendArticleCard(..., { frame: true })` adds a framed header (title, subtitle, "Tap the card to read") above the link-preview card.
- chore: GitHub releases now get their title and notes from this file automatically.

# 1.6.2 (NYXCORE)

- feat: cooler text tables: rounded box frame, upper-case header, dotted row dividers, 📊 title.
- fix: `sendArticleCard` now sends a real link-preview card with your title, subtitle and image (the thumbnail is downloaded for you). The old external-ad card is still available with `style: 'ad'`.

# 1.6.1 (NYXCORE)

- fix: `markdownTable` now sends aligned monospace tables by default (works on every WhatsApp). The native rich table gave "your version of WhatsApp does not support it" on current WhatsApp, so it is now opt-in: `{ markdownTable, richTable: true }` (experimental).
- feat: `renderTextTables(markdown, { title })`; `parseMarkdownTables` now also returns column alignment (`align`).
- fix: article cards also send `mediaUrl` and `sourceType: 'URL'`.

# 1.6.0 (NYXCORE)

- feat: AI Markdown tables: `sock.sendMessage(jid, { markdownTable: md, tableTitle? })` turns Markdown pipe tables into WhatsApp's native rich table (text before / between / after the tables is kept; several tables; escaped pipes; every row must have the same number of columns).
- feat: `parseMarkdownTables(md, { title })` and `markdownToAIRichResponse(md, { title })` for lower-level control.
- feat: `sock.sendArticleCard(jid, { text?, title, body?, url?, thumbnailUrl?, mediaType?, renderLargerThumbnail?, showAdAttribution? })`: a tappable link / help-center style card (text message + contextInfo.externalAdReply).
- note: both are WhatsApp-only features, and WhatsApp decides the final look of the card / table.

# 1.5.4 (NYXCORE)

- fix: chat lock now uses the index WhatsApp really sends (`['lock', chatJid]`, captured from a real phone), instead of the guessed `lockChat`.
- fix: `app-state.mutation` now names the real action instead of always `timestamp`.

# 1.5.3 (NYXCORE)

- fix: chat tools (archive, pin, lock, clear...) wrongly said the app-state key was missing on sockets without `getAppStateSyncKey` (e.g. the nyxcoresocket package). The key is now read from the auth state, and the phone is asked through `relayMessage`.

# 1.5.2 (NYXCORE)

- feat: new event `app-state.mutation` ({ index, action, value, version }): every app-state change from the phone, raw. Lets you see exactly what WhatsApp sends for things like chat lock.

# 1.5.1 (NYXCORE)

- fix: chat tools (archive, lock, clear, pin, mute, mark read) no longer fail straight away with `myAppStateKey ("...") not present`: they ask your phone for the key, wait up to 30 s (`makeChatTools(sock, { keyWaitMs })`) and then continue, or fail with a clear message

# 1.5.0 (NYXCORE)

- feat: cleaner modules: the helpers are now small files in `src/Socket/nyx/` (pairing, channels, status, groupStatus, stickerPack, chats, presence, html). `makeNyxHelpers(sock)` still returns everything, nothing was renamed.
- feat: chat tools: `archiveChat`, `unarchiveChat`, `lockChat`, `unlockChat`, `clearChat`, `deleteChat`, `pinChat`, `unpinChat`, `muteChat`, `unmuteChat`, `markChatRead`, `markChatUnread`. Archive / clear / read no longer need you to find the last message first.
- feat: `setDisappearing(jid, 'off' | '24h' | '7d' | '90d' | seconds)` works for private chats and groups
- feat: `pinMessage(jid, key, seconds?)` and `unpinMessage(jid, key)`
- feat: `chatModify({ lock: true | false }, jid)` (chat lock)
- feat: `postGroupTextStatus` / `postGroupMediaStatus` and `sendStickerPack` shortcuts

# 1.4.0 (NYXCORE)
- feat: `keepPresence('online' | 'offline', { intervalMs, settleMs })` in the helpers: keeps the account showing online (always online) or offline (always offline, re-applied right after every incoming message). Returns `{ set(mode), stop(), mode }`.
- feat: `useNyxAuthState(folder)`: drop-in for useMultiFileAuthState with atomic writes, damaged files quarantined (`*.corrupt`) instead of lost, and automatic recovery of creds.json from `creds.json.bak`. Stops the "failed to decrypt / Bad MAC" storms that follow a crash or restart in the middle of a write.
- feat: `exportSessionBackup(folder, password?)` and `importSessionBackup(buffer, folder, password?)`: one-file session backup (gzip, AES-256-GCM when a password is given) and restore

# 1.3.1 (NYXCORE)

- feat: sharper, smoother HTML previews: recorded at 2x pixel density, 20 fps, 720px wide output
- feat: uses the browser's screencast (a frame every real change, exact timing), with the old screenshot loop as fallback
- feat: new options `quality` ('low' | 'medium' | 'high'), `scale` (1-3) and `outputWidth`
- feat: phone-sized default viewport (390x844); better encoding (lanczos scaling, CRF 21, medium preset)

# 1.3.0 (NYXCORE)

- feat: `renderHtmlPreview(html, opts)` records an HTML page in a headless browser and returns an mp4 (needs playwright/puppeteer + ffmpeg, all optional)
- feat: `canRenderHtmlPreview()` checks the machine first
- feat: `sock.sendHtmlPage(jid, html, opts)` sends an animated preview + the file, or just the file when no browser exists
- security: the recorded page cannot reach localhost or private network addresses
- 3D (WebGL) pages are detected and recorded in software mode (smaller, slower)

# 1.2.0 (NYXCORE)

- feat: `sock.sendHtmlFile(jid, html, fileName, { caption, quoted })` sends an HTML page as a proper file
- feat: `sock.sendAnimatedPreview(jid, mp4, { caption, quoted })` sends a looping GIF-style preview
- feat: `sock.sendHtmlWithPreview(jid, html, mp4, opts)` sends the preview and then the file

# 1.1.0 (NYXCORE)

- feat: `sock.safePairingCode(phone, opts)` waits for the socket, retries, returns `{ code, formatted }`
- feat: `makeResilientSocket(config, { onSocket, onGiveUp })` auto reconnect with backoff (515 reconnects at once; 401/440/403 stop)
- feat: channel helpers `followChannel` (jid, link or invite code), `unfollowChannel`, `reactToChannelPost`
- feat: status helpers `postTextStatus`, `postMediaStatus`, `viewStatus`, `reactToStatus`
- feat: exports `normalizePhone`, `formatPairingCode`, `parseChannelInvite`, `backoffDelay`

# 7.0.0-rc14 (2026-07-29)



