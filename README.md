<div align="center">

# NYXCORE Baileys

**A WhatsApp Web library for Node.js, built for bots that need to do more.**

`@nyxcore/nyxcorebailey` · TypeScript · WebSocket (no browser) · MIT

</div>

NYXCORE Baileys is a WhatsApp Web (multi-device) library with its own release line, its own features and its own maintainer. It builds on the open-source Baileys protocol work (credit and the original MIT notice are kept in [LICENSE](LICENSE)), and adds the things bot builders keep rewriting by hand: games and animation helpers, real edit / poll-vote decryption, button routing that works for other people, group status, albums, sticker packs, events, and self-diagnosis.

It is not affiliated with or endorsed by WhatsApp. Use it responsibly: no spam, no stalkerware, no bulk unsolicited messaging.

> [!NOTE]
> Everything in the standard Baileys 7 API (`makeWASocket`, `sock.ev`, `sendMessage`, auth state, groups, newsletters…) works the same here, and the sections further down still document it. This page covers what NYXCORE adds.

## What you get

| Area | What's new |
|---|---|
| **Decryption** | Edits from the normal WhatsApp app and poll votes are decrypted for you and emitted as `messages.edit` / `poll.vote`. A persistent secret store keeps this working across restarts. Phone and LID ids are both tried. |
| **Sending** | Group status, normal status, albums, picture slides (swipeable carousel), slideshow stickers, self-updating and self-deleting messages, sticker packs, events, queued / bulk sending with safe gaps. |
| **Buttons** | Native-flow buttons get the routing node automatically, so they show up for **everyone**, not just you. |
| **Bots & games** | `waitForMessage / Reply / Button / Reaction`, polls as quizzes, `sendPollGame` (timed quiz with a leaderboard), `animate`, `typewriter`, `countdown`. |
| **Reliability** | App-state key check + repair, `deleteForMe`, `diagnose()`, crash-safe auth state, one-file session backup. |
| **Chat tools** | Archive, lock, clear, delete, pin, mute, mark read, disappearing messages, pin messages. Private chats and groups. |
| **Presence** | `keepPresence`: stay always online or always offline. |
| **HTML pages** | Send an HTML file with a recorded animated preview. |
| **Rich messages** | Markdown tables as native WhatsApp tables, tappable article cards. |
| **Debugging** | `app-state.mutation` event: see every raw app-state change from your phone. |
| **Media** | Sticker maker with pack name/author, voice-note converter, view-once opener. |

## Install

```bash
npm install @nyxcore/nyxcorebailey
```

```js
const { default: makeWASocket, useMultiFileAuthState } = require('@nyxcore/nyxcorebailey')

const { state, saveCreds } = await useMultiFileAuthState('./session')
const sock = makeWASocket({
  auth: state,
  secretStore: { path: './session/message-secrets.jsonl' }, // recommended
})
sock.ev.on('creds.update', saveCreds)
```

Node 20+. `ffmpeg` is optional (voice notes, animated stickers); `sharp` is optional (faster static stickers).

## Decryption and events

```js
sock.ev.on('messages.edit', edits => {
  for (const e of edits) console.log(e.editor, 'changed', e.key.id, 'to', e.text)
})

sock.ev.on('poll.vote', votes => {
  for (const v of votes) console.log(v.voter, 'voted', v.options) // option names, [] = vote removed
})
```

- `messages.edit`: `{ key, editor, text, message, timestamp }`. `key` is the original message. Works for edits made in the real WhatsApp app, including messages typed on the bot account's own phone.
- `poll.vote`: `{ pollKey, voter, voterIds, options, hashes, timestamp, voteKey }`.
- `secretStore: { path, max }` saves each message's secret (and poll options) to a JSONL file. Without `path` it is memory-only. Default cap is 20,000 messages.
- `sock.secretStore` exposes `get / getSecret / remember / size`.

## Sending

```js
// Group status (the status shown in a group's header) and normal status
await sock.sendGroupStatus(groupJid, { image: buf, caption: 'Hi' })
await sock.sendStatus({ text: 'Hello' }, { statusJidList: [jid1, jid2] })

// Album (one swipeable bubble, 2+ items)
await sock.sendAlbum(jid, [{ image: a, caption: '1' }, { image: b }, { video: c }])

// Sticker pack
await sock.sendMessage(jid, { stickerPack: { name: 'Pack', publisher: 'Me', cover, stickers: [{ image: s1, emojis: ['😀'] }] } })

// Events and RSVPs
const ev = await sock.sendEvent(jid, { name: 'Game night', start: new Date(Date.now() + 864e5), location: 'My place', extraGuestsAllowed: true })
const { going, notGoing, maybe, byVoter } = await sock.collectRsvps(ev, { timeout: 60_000 })

// Gentle sending (per-chat queue with random gaps / one chat at a time)
await sock.sendQueued(jid, { text: 'one' }, { minGap: 900, jitter: 500 })
await sock.sendBulk([jid1, jid2], { text: 'Announcement' }, { delay: 2500 })
```

**Buttons:** native-flow / interactive messages get the `<biz>` routing node added automatically, so recipients see the buttons too (carousels included).

### View-once text

WhatsApp is rolling out text that can be opened once (long-press the send button, then "View once"). Bailey can send it too.

```js
await sock.sendViewOnceText(jid, 'the code is 4821')
await sock.sendViewOnceText(jid, 'secret', { quoted: msg, mentions: [jid2] })
await sock.sendViewOnceText(jid, 'secret', { wrap: false })   // the flag only, without the view-once wrapper

// the normal way works as well
await sock.sendMessage(jid, { text: 'the code is 4821', viewOnce: true })

// read one that someone sent you
import { getViewOnceText } from '@nyxcore/nyxcorebailey'
const secret = getViewOnceText(msg)   // the text, or null when it is not a view-once text
```

- It is an `extendedTextMessage` with its `viewOnce` flag set, wrapped in `viewOnceMessage` like view-once photos and videos. If a WhatsApp version wants the flag without the wrapper, use `wrap: false`.
- **Experimental.** The feature is still reaching phones (beta first). A phone that does not have it shows the text like a normal message, so do not use it for anything that must stay private.
- Up to 4096 characters.

### Scheduled messages

Send a message later, to a private chat, a group or a channel.

```js
// in 10 minutes ("30s", "2h", "1d12h", "1w" work too)
const s = await sock.scheduleMessage(jid, { text: 'Good morning!' }, '10m')

// at a date: a Date, epoch milliseconds, or a date string
await sock.scheduleMessage(groupJid, { image: { url: 'https://example.com/a.jpg' }, caption: 'Merry Christmas' }, new Date('2026-12-25T08:00:00Z'))
await sock.scheduleMessage('1203630000000@newsletter', { text: 'New post tomorrow' }, Date.now() + 86_400_000)

sock.listScheduled()           // everything waiting, soonest first
sock.listScheduled(groupJid)   // one chat
await sock.cancelScheduled(s.id)        // true when it was waiting
await sock.cancelAllScheduled(groupJid) // how many were cancelled

// keep waiting messages through a restart
import { makeJsonFileScheduleStore } from '@nyxcore/nyxcorebailey'
await sock.setScheduleStore(makeJsonFileScheduleStore('./scheduled.json'))   // call once, after connecting
```

- It works for any chat id: `@s.whatsapp.net`, `@g.us` and `@newsletter`. The message is sent with `sendMessage`, so any content that works there works here.
- **This is bot-side scheduling.** (WhatsApp's own server-side scheduling is in the next section.) WhatsApp's own "schedule message" feature (10 minutes to 14 days ahead) keeps the message on WhatsApp's servers, and its wire format is not public. Here Bailey keeps the message and sends it at the time, so it only goes out while your bot is running. A store (above) makes it survive a restart. `setScheduleStore(store, { missed: 'drop' })` throws away messages whose time passed while the bot was off; the default sends them late.
- Default window: 1 second to 14 days ahead, like WhatsApp. Change it with `{ minAheadMs, maxAheadMs }`.
- A failed send (connection down) is retried: `{ retries: 2, retryDelayMs: 5000 }`. `{ onSent(sent, item), onError(error, item) }` tell you the result. After the last try the message is dropped.
- Put plain JSON in `content` (use `{ url }` for media) so a store can save it. A `quoted` message in `sendOptions` is not kept.
- Your own store: `{ load(): list, save(list) }`, sync or async.

### WhatsApp's own scheduled messages

The message is handed to WhatsApp, which keeps it on its servers and posts it at the time, even while your bot is off. It shows in the chat's "scheduled" list on your phone.

```js
// text, or ONE image/video, in a private chat or a group
const sent = await sock.sendMessage(jid, { text: 'Good morning!' }, { scheduledTimestamp: new Date('2026-12-25T08:00:00Z') })
// a number is unix seconds
await sock.sendMessage(groupJid, { image: { url: 'https://example.com/a.jpg' }, caption: 'Merry Christmas' }, { scheduledTimestamp: Math.floor(Date.now() / 1000) + 3600 })

// cancel it before it is posted (only for messages sent by this socket, same cache)
await sock.unscheduleMessage(jid, sent.key)
```

- Only text or one image/video, not view-once. No channels, bots, status or broadcasts. No edits, deletes, pins or reactions. The time must be in the future.
- Bailey keeps a record of each one in `sock.scheduledMessageCache` (30 days; pass your own with `config.scheduledMessageCache`) so `unscheduleMessage` works. It is in memory by default, so after a restart you can no longer cancel from the bot (use the phone).
- This version sends and cancels. It does not yet show the revealed message when WhatsApp posts it to your bot.
- If the chat already holds the most scheduled messages WhatsApp allows, WhatsApp refuses it. This Bailey does not wait for that answer yet, so the send can look successful; check on your phone.
- Use `scheduleMessage` above for anything WhatsApp cannot schedule (documents, polls, channels, long delays).

### Ported from official Baileys 7.3.0

```js
// ask someone to share their location
await sock.sendMessage(jid, { requestLocation: true })

// vote in a poll (names exactly as in the poll; [] removes your vote) and answer an event
await sock.sendMessage(jid, { pollVote: { key: poll.key, selectedOptions: ['Friday'] } })
await sock.sendMessage(jid, { eventResponse: { key: event.key, response: 'going' } }) // or 'notGoing', 'maybe'

// keep a message in a chat with disappearing messages, and undo it
await sock.sendMessage(jid, { keep: message.key })
await sock.sendMessage(jid, { unkeep: message.key })

// group admin reports
await sock.groupAllowAdminReports(groupJid, true)
await sock.groupReportMessageToAdmins(groupJid, messageId)
const reports = await sock.groupFetchAdminReports(groupJid) // [{ messageId, reporters: [{ jid, timestamp }] }]
const meta = await sock.groupMetadata(groupJid) // meta.allowAdminReports, meta.suspended
```

- `pollVote` and `eventResponse` need the secret of the poll or event: Bailey takes it from `sock.secretStore` or from `getMessage`, or you pass `messageSecret`.
- Also from 7.3.0: AES-GCM data with a cut-off tag is refused, `BufferJSON.reviver` only turns real byte arrays into a Buffer, registration ids use WhatsApp Web's range, and the default WhatsApp Web version is 2.3000.1060042243.
- Not ported (yet): offer buttons, `addPollOption`, Bun support, calls on Android sessions. Buttons, lists and quick replies already work in this Bailey.

### Interactive buttons

Our own buttons, no extra package. Quick replies, links, copy, call, location and pick lists, with an optional picture on top.

```js
// 1. buttons under a message
await sock.sendButtons(jid, {
  text: 'Delete this file?',
  title: 'Careful',                    // bold line on top (optional)
  footer: 'This cannot be undone',     // small grey line (optional)
  image: { url: 'https://example.com/a.jpg' }, // or video / document (optional)
  buttons: [
    { text: 'Yes, delete', id: 'yes' },                   // quick reply: sends the id back
    { text: 'Open site', url: 'https://example.com' },    // opens a link
    { text: 'Copy code', copy: 'ABC-123' },               // copies text
    { text: 'Call us', phone: '+2348000000000' },         // starts a call
    { text: 'Share location', location: true },           // asks for the location
    { text: 'Remind me', reminder: 'event-1' },           // "Remind me" (WhatsApp asks when)
    { text: 'Open page', webview: 'https://example.com' } // opens a page inside WhatsApp (experimental)
    // or any native-flow button yourself: { name: 'cta_url', buttonParamsJson: '{...}' }
  ]
})

// 2. a pick list (one button that opens a list of rows)
await sock.sendList(jid, {
  text: 'What do you want?',
  buttonText: 'Open menu',
  sections: [{ title: 'Fruit', rows: [{ id: 'a', title: 'Apple', description: 'red' }, { id: 'b', title: 'Banana' }] }]
})

// 3. ask and wait for the answer (returns { id } or { id: null } when nobody answered in time)
const { id } = await sock.askButtons(jid, { text: 'Sure?', buttons: [{ text: 'Yes', id: 'y' }, { text: 'No', id: 'n' }] }, { from: sender, timeout: 30000 })

// 3b. a yes / no question: true, false, or null when nobody answered
const ok = await sock.sendConfirm(jid, { text: 'Delete this file?', yes: 'Delete', no: 'Keep' }, { from: sender })

// 4. read a tap from any incoming message
import { parseButtonReply } from '@nyxcore/nyxcorebailey'
const tap = parseButtonReply(msg)   // { id, text, kind } or null
```

- Up to 10 buttons per message and only one list button. Quick-reply ids must be different.
- **Remind me, Cancel reminder and Open page (webview) are drawn on Android only.** An iPhone does not show them, so keep them for Android or add `fallbackText: true`. Quick reply, link, copy and call show on both.
- The `<biz>` routing node is added for you. Without it WhatsApp accepts the message but shows only the text.
- WhatsApp decides which phones draw buttons. If a phone shows only the text, add `fallbackText: true`: the choices are then also written under the text as a numbered list.
- `askButtons` only counts an answer that belongs to THESE buttons, so a tap on an older menu is ignored.
- **The bot's own phone cannot tap quick replies or lists.** WhatsApp greys them out on a message sent by the same account. When `askButtons` / `sendConfirm` is asked in reply to a message from the bot's own account (`quoted.key.fromMe`), typed answers switch on by themselves: the choices are numbered under the text and the owner answers with the number, the button text or the id. Pass `typed: true` / `typed: false` to force it. Link, copy and call buttons always work.

### Picture slides

`sendSlides` sends 2 to 10 pictures as one swipeable carousel, like a slideshow. Every slide is a card with a picture, an optional title, caption, footer and buttons.

```js
await sock.sendSlides(jid, [
  {
    image: { url: 'https://example.com/1.jpg' },   // a url, a Buffer or a stream
    title: 'Cat',                                   // bold line
    caption: 'This one is sleepy',                  // text under the picture
    footer: 'slide 1/3',                            // small grey line
    buttons: [
      { text: 'Open',  url: 'https://example.com' }, // opens a link
      { text: 'Copy',  copy: 'CODE123' },            // copies text
      { text: 'Pick',  id: 'cat' }                   // quick reply, comes back as a button response
    ]
  },
  { image: buffer2, caption: 'Second picture' },
  { image: buffer3, title: 'Last one' }
], { text: 'My pictures', footer: 'swipe →' })

// the same pictures as the normal grouped album (works on every account)
await sock.sendSlides(jid, slides, { mode: 'album' })
```

- A slide can carry a short sound clip: `{ image, caption, audio: { url: 'https://example.com/meow.ogg' } }` (experimental).
- Needs at least 2 and at most 10 slides, and every slide needs an image.
- Button taps arrive as normal button replies, so `waitForButton` works on them.
- Carousels are built from WhatsApp's interactive-message format and WhatsApp decides who can see them: they render on WhatsApp Web / Desktop and may render on Android, but on iPhone only the text shows (confirmed on one iPhone). If the other person does not see the carousel, use `mode: 'album'`.


### Fun helpers

```js
// A message that updates itself every 5 s (at least 2 s). Stops after `rounds` updates, on stop(), or after 3 failures.
const ticker = await sock.sendLiveTicker(jid, async () => `₿ ${await getPrice()}`, { intervalMs: 5000, rounds: 30, finalText: 'Market closed' })
await ticker.stop()

// A message that deletes itself for everyone after 30 seconds (timers are lost when the bot restarts)
const t = await sock.sendTimedMessage(jid, { text: 'This disappears' }, 30)
t.cancel()      // keep it after all
await t.deleteNow()

// A quiz game with polls: faster right answers earn more (1000 down to 100), a leaderboard at the end
const { ranking } = await sock.sendPollGame(jid, [
  { question: 'Capital of France?', options: ['Rome', 'Paris', 'Oslo'], answer: 'Paris' },
  { question: '2 + 2?', options: ['3', '4'], answer: 1, seconds: 10 }
], { seconds: 20 })

// 2 to 8 pictures as ONE animated sticker (needs ffmpeg). Add `audio` and it becomes a sound sticker.
await sock.sendSlideshowSticker(jid, [img1, img2, img3], { ms: 600, pack: 'My pack', author: 'Me' })
await sock.sendSlideshowSticker(jid, [img1, img2], { audio: { url: 'https://example.com/pop.ogg' } })
```

### Voice and video calls

Calls come from the separate `baileys-voip` package, so they are optional. Install it, then ask for the call manager:

```sh
npm i baileys-voip node-datachannel   # and ffmpeg on the PATH
```

```js
const calls = await sock.getCallManager()
calls.on('incoming', offer => offer.accept())
const call = await calls.place('2348012345678@s.whatsapp.net')
```

See the `baileys-voip` README for players, video and group calls. It has not been tested with this fork yet.

## Games and live messages

```js
// wait for people
const msg   = await sock.waitForMessage(jid, { from: userJid, timeout: 30_000, filter: m => true })
const reply = await sock.waitForReply(jid, userJid, { timeout: 30_000 })      // { text, message } | null
const tap   = await sock.waitForButton(jid, userJid, { timeout: 30_000 })      // { id, message } | null
const react = await sock.waitForReaction(sentMsg.key, { emoji: '🔫', timeout: 10_000 }) // { emoji, from } | null
// all of them accept includeSelf: true to also react to the bot's own account

// polls as quizzes
const poll  = await sock.sendQuiz(jid, 'Capital of Nigeria?', ['Lagos', 'Abuja', 'Kano'])
const { voters, byVoter } = await sock.collectVotes(poll, { timeout: 20_000 })

// live-edit effects
await sock.animate(jid, ['⏳', '⌛', '✅'], { interval: 800 })
await sock.typewriter(jid, 'Typing this out…')
await sock.countdown(jid, 5, { label: 'Starts in', doneText: 'Go!' })
```

Edits are spaced out (700 ms minimum) so WhatsApp doesn't rate-limit them.

## Reliability

```js
await sock.diagnose()
// { connected, user, lid, syncState, appStateKey:{id,present}, preKeysOnServer,
//   secretStore:{size,persistent,path}, queues, problems:[], healthy }

await sock.deleteForMe(msg.key)                 // delete only for you; fixes the key first if needed
await sock.ensureAppStateKey({ force: true })   // check the key, ask your phone for it if missing
await sock.requestAppStateKey()
```

The app-state key is checked automatically ~25 s after connecting (`autoRepairAppStateKey: false` turns that off). If the phone never answers, re-linking the device is the fix.

## Media helpers

```js
await sock.sendSticker(jid, './pic.png', { pack: 'My Pack', author: 'Me', emojis: ['🔥'], fit: 'crop' })
const webp = await sock.makeSticker(buffer, { animated: true, quality: 80 }) // video/gif needs ffmpeg
await sock.sendVoiceNote(jid, './song.mp3')                                  // ffmpeg → ogg/opus voice note
const { type, buffer: media, caption, mimetype } = await sock.openViewOnce(receivedMsg)
```

Inputs can be a `Buffer`, a file path, or an `http(s)` URL.

## Options added to `makeWASocket`

| Option | Default | What it does |
|---|---|---|
| `secretStore` | memory only | `{ path?, max? }` persist message secrets |
| `autoRepairAppStateKey` | `true` | check / request the app-state key after connecting |

## Chat tools

Archive, lock, clear, pin, mute and more, for private chats and groups. All of them are on the socket (`sock.archiveChat(...)`) and also in `makeNyxHelpers(sock)`.

```js
await sock.archiveChat(jid)            // and sock.unarchiveChat(jid)
await sock.lockChat(jid)               // and sock.unlockChat(jid): moves it to / from "Locked chats"
await sock.clearChat(jid)              // clear all messages
await sock.deleteChat(jid)
await sock.pinChat(jid)                // and sock.unpinChat(jid)
await sock.muteChat(jid, 8 * 3600e3)   // ms, and sock.unmuteChat(jid)
await sock.markChatRead(jid)           // and sock.markChatUnread(jid)

// disappearing messages: 'off' | '24h' | '7d' | '90d' | seconds (private chats and groups)
await sock.setDisappearing(jid, '7d')

// pin a message inside a chat (seconds, default 7 days)
await sock.pinMessage(jid, msg.key, 86400)
await sock.unpinMessage(jid, msg.key)
```

- Archive, clear, delete and mark-read use "up to now" automatically. Pass the last message as a second argument if you want an exact range.
- Archive, lock, clear, pin and mute are synced through WhatsApp's **app state** and need the app-state key. If it is missing, the tools ask your phone for it and wait up to 30 s (`makeChatTools(sock, { keyWaitMs })`) before failing with a clear message. This works on any socket, because the key is read from the auth state.
- `chatModify({ lock: true | false }, jid)` is also supported. The lock format (`['lock', chatJid]`) was captured from a real phone with the `app-state.mutation` event below.
- Chat lock, like the rest of these, only works on the Bailey socket (`@nyxcore/nyxcorebailey`). Other socket packages do not know the lock action.

## Session safety

```js
const { useNyxAuthState, exportSessionBackup, importSessionBackup } = require('@nyxcore/nyxcorebailey')

// drop-in for useMultiFileAuthState
const { state, saveCreds } = await useNyxAuthState('./session', {
  onRecover: info => console.log(info.action, info.file), // 'restored-from-backup' | 'quarantined'
})

// one-file backup (gzip, AES-256-GCM when a password is given)
const backup = await exportSessionBackup('./session', 'my password')
const files  = await importSessionBackup(backup, './session', 'my password') // returns how many files were written
```

- Writes are atomic, so a crash or restart in the middle of a write cannot leave a half-written file.
- A damaged file is moved aside (`*.corrupt`) instead of lost, and `creds.json` is recovered from `creds.json.bak` automatically. This stops the "failed to decrypt / Bad MAC" storms that follow a bad shutdown.
- If you clean old files out of your session folder, never delete `session-*`, `pre-key-*`, `sender-key-*` or `app-state-sync-key-*`. They are real encryption keys.

## Presence

```js
const p = sock.keepPresence('online')   // always online
p.set('offline')                        // switch to always offline
p.stop()
```

Options: `{ intervalMs = 25000, settleMs = 1500 }`. In `offline` mode the status is applied again right after every incoming message, because WhatsApp turns you "online" when a message arrives.

## HTML pages

```js
await sock.sendHtmlFile(jid, html, 'page.html', { caption, quoted })
await sock.sendAnimatedPreview(jid, mp4, { caption, quoted })     // looping GIF-style video
await sock.sendHtmlWithPreview(jid, html, mp4, { caption })
const { previewed, reason } = await sock.sendHtmlPage(jid, html, { quality: 'high' }) // records a preview, falls back to the file only

const ok  = await canRenderHtmlPreview()                // is a headless browser + ffmpeg available?
const mp4 = await renderHtmlPreview(html, { quality: 'high', scale: 2, outputWidth: 720 })
```

- Recording uses the browser's screencast (a frame for every real change), 20 fps, phone-sized viewport (390x844), 720 px wide output. Options: `quality` (`'low' | 'medium' | 'high'`), `scale` (1 to 3), `outputWidth`.
- Needs `playwright` or `puppeteer` and `ffmpeg` (all optional). 3D (WebGL) pages are recorded in software mode.
- The recorded page cannot reach localhost or private network addresses.

## Pairing, reconnecting, channels and status

```js
const { code, formatted } = await sock.safePairingCode('2348012345678', { retries: 3 })

const { makeResilientSocket } = require('@nyxcore/nyxcorebailey')
makeResilientSocket(config, { onSocket: s => { /* use s */ }, onGiveUp: () => {} }) // auto reconnect with backoff

await sock.followChannel('https://whatsapp.com/channel/...')   // jid, link or invite code
await sock.unfollowChannel(jid)
await sock.reactToChannelPost(jid, serverId, '🔥')

await sock.postTextStatus('Hello', [jid1, jid2])
await sock.postMediaStatus({ image: buf, caption: 'Hi' }, [jid1])
await sock.viewStatus(statusMsg.key)
await sock.reactToStatus(statusMsg.key, '❤️')

await sock.postGroupTextStatus(groupJid, 'Hi')
await sock.postGroupMediaStatus(groupJid, { image: buf })
await sock.sendStickerPack(jid, { name: 'Pack', publisher: 'Me', cover, stickers })
```

`safePairingCode` waits for the socket, retries, and returns the code both raw and formatted. `makeResilientSocket` reconnects at once on 515 and stops on 401 / 440 / 403. Helpers like `normalizePhone`, `formatPairingCode`, `parseChannelInvite` and `backoffDelay` are exported too.

## Seeing what WhatsApp sends: `app-state.mutation`

Every change your phone syncs to the bot (archive, pin, mute, lock, delete-for-me, contacts…) is also emitted raw, so you can see formats that are not documented:

```js
sock.ev.on('app-state.mutation', ({ index, action, value, version }) => {
  console.log(action, index, version, value)
})
```

- `index`: for example `['lock', '1203…@g.us']` or `['deleteMessageForMe', chatJid, messageId, '1', '0']`
- `action`: the name of the real action field (for example `lockChatAction`, `deleteMessageForMeAction`, `muteAction`)
- `value`: the action's content, `version`: the sync version

This is how the chat-lock format was found: turn the event on, do the action on your phone, read the index and value. Your own changes made with `chatModify` appear here too.

## AI Markdown tables and article cards

```js
// Markdown pipe tables (what ChatGPT / Claude write) become a real WhatsApp table
await sock.sendMessage(jid, {
  markdownTable: `Current plans:

| Plan | Storage | Price |
| --- | ---: | ---: |
| Basic | 10 GB | $5 |
| Pro | 100 GB | $15 |

Choose the plan that works for you.`,
  tableTitle: 'Plan comparison', // optional, shown on the first table
})

// tappable link / help-center style card
await sock.sendArticleCard(jid, {
  text: 'Learn more in these articles:',     // optional, shown above the card
  title: 'How to create and share a status',
  body: 'WhatsApp Help Center',              // optional
  url: 'https://faq.whatsapp.com/123456',    // opened when the card is tapped
  thumbnailUrl: 'https://example.com/help.png',
  // style: 'preview' (default, a link-preview card with your title/body/image) or 'ad' (external-ad style)
})
```

- Tables are sent as aligned monospace tables by default, which every WhatsApp can show. The native WhatsApp rich table is experimental: add `richTable: true` (many WhatsApp versions answer with \"your version of WhatsApp does not support it\"). `renderTextTables(md, { title })` gives you the text version directly.
- Tables: several tables per message, text around them is kept, a header row and data rows, escaped pipes (`\|`), and every row must have the same number of columns (otherwise it throws a clear error). Column alignment markers (`---:`) are accepted but WhatsApp's table has no alignment.
- Lower level: `parseMarkdownTables(md, { title })` returns the text / table parts, `markdownToAIRichResponse(md, { title })` returns the rich response message.
- Under the hood the table is a `richResponseMessage` wrapped as a bot-forwarded message. The article card is a text message with `contextInfo.externalAdReply`. WhatsApp decides the final look of both.

## Credits

Built on the protocol research and code of the Baileys project ([WhiskeySockets/Baileys](https://github.com/WhiskeySockets/Baileys)), MIT licensed, with thanks to [@pokearaujo](https://github.com/pokearaujo/multidevice), [@Sigalor](https://github.com/sigalor/whatsapp-web-reveng) and [@Rhymen](https://github.com/Rhymen/go-whatsapp/). The reference documentation below is the standard Baileys API that NYXCORE Baileys keeps.

---

# API reference (standard Baileys)

## Example

Do check out & run [example.ts](Example/example.ts) to see an example usage of the library.
The script covers most common use cases.
To run the example script, download or clone the repo and then type the following in a terminal:
1. ``` cd path/to/Baileys ```
2. ``` yarn ```
3. ``` yarn example ```

## Install

Install the NYXCORE package:
```
npm install @nyxcore/nyxcorebailey
```

To install the current GitHub branch instead of the published package:
```
npm install github:NYXCORE-X/NYXCORE-BAILEY
```

Then import your code using:
```ts
import makeWASocket from '@nyxcore/nyxcorebailey'
```

The npm command becomes available after the first public release. Maintainers must configure npm Trusted Publishing for `NYXCORE-X/NYXCORE-BAILEY` and the `publish-release.yml` workflow before creating a release tag.

# Links

- [Discord](https://discord.gg/WeJM5FP9GG)
- [Docs](https://baileys.wiki/docs/intro/)

# Index

- [Connecting Account](#connecting-account)
    - [Connect with QR-CODE](#starting-socket-with-qr-code)
    - [Connect with Pairing Code](#starting-socket-with-pairing-code)
    - [Receive Full History](#receive-full-history)
- [Important Notes About Socket Config](#important-notes-about-socket-config)
    - [Caching Group Metadata (Recommended)](#caching-group-metadata-recommended)
    - [Improve Retry System & Decrypt Poll Votes](#improve-retry-system--decrypt-poll-votes)
    - [Receive Notifications in Whatsapp App](#receive-notifications-in-whatsapp-app)

- [Save Auth Info](#saving--restoring-sessions)
- [Handling Events](#handling-events)
    - [Example to Start](#example-to-start)
    - [Decrypt Poll Votes](#decrypt-poll-votes)
    - [Summary of Events on First Connection](#summary-of-events-on-first-connection)
- [Implementing a Data Store](#implementing-a-data-store)
- [Whatsapp IDs Explain](#whatsapp-ids-explain)
- [Utility Functions](#utility-functions)
- [Sending Messages](#sending-messages)
    - [Non-Media Messages](#non-media-messages)
        - [Text Message](#text-message)
        - [Quote Message](#quote-message-works-with-all-types)
        - [Mention User](#mention-user-works-with-most-types)
        - [Forward Messages](#forward-messages)
        - [Location Message](#location-message)
        - [Contact Message](#contact-message)
        - [Reaction Message](#reaction-message)
        - [Pin Message](#pin-message)
        - [Poll Message](#poll-message)
    - [Sending with Link Preview](#sending-messages-with-link-previews)
    - [Media Messages](#media-messages)
        - [Gif Message](#gif-message)
        - [Video Message](#video-message)
        - [Audio Message](#audio-message)
        - [Image Message](#image-message)
        - [ViewOnce Message](#view-once-message)
- [Modify Messages](#modify-messages)
    - [Delete Messages (for everyone)](#deleting-messages-for-everyone)
    - [Edit Messages](#editing-messages)
- [Manipulating Media Messages](#manipulating-media-messages)
    - [Thumbnail in Media Messages](#thumbnail-in-media-messages)
    - [Downloading Media Messages](#downloading-media-messages)
    - [Re-upload Media Message to Whatsapp](#re-upload-media-message-to-whatsapp)
- [Reject Call](#reject-call)
- [Send States in Chat](#send-states-in-chat)
    - [Reading Messages](#reading-messages)
    - [Update Presence](#update-presence)
- [Modifying Chats](#modifying-chats)
    - [Archive a Chat](#archive-a-chat)
    - [Mute/Unmute a Chat](#muteunmute-a-chat)
    - [Mark a Chat Read/Unread](#mark-a-chat-readunread)
    - [Delete a Message for Me](#delete-a-message-for-me)
    - [Delete a Chat](#delete-a-chat)
    - [Star/Unstar a Message](#starunstar-a-message)
    - [Disappearing Messages](#disappearing-messages)
- [User Querys](#user-querys)
    - [Check If ID Exists in Whatsapp](#check-if-id-exists-in-whatsapp)
    - [Query Chat History (groups too)](#query-chat-history-groups-too)
    - [Fetch Status](#fetch-status)
    - [Fetch Profile Picture (groups too)](#fetch-profile-picture-groups-too)
    - [Fetch Bussines Profile (such as description or category)](#fetch-bussines-profile-such-as-description-or-category)
    - [Fetch Someone's Presence (if they're typing or online)](#fetch-someones-presence-if-theyre-typing-or-online)
- [Change Profile](#change-profile)
    - [Change Profile Status](#change-profile-status)
    - [Change Profile Name](#change-profile-name)
    - [Change Display Picture (groups too)](#change-display-picture-groups-too)
    - [Remove display picture (groups too)](#remove-display-picture-groups-too)
- [Groups](#groups)
    - [Create a Group](#create-a-group)
    - [Add/Remove or Demote/Promote](#addremove-or-demotepromote)
    - [Change Subject (name)](#change-subject-name)
    - [Change Description](#change-description)
    - [Change Settings](#change-settings)
    - [Leave a Group](#leave-a-group)
    - [Get Invite Code](#get-invite-code)
    - [Revoke Invite Code](#revoke-invite-code)
    - [Join Using Invitation Code](#join-using-invitation-code)
    - [Get Group Info by Invite Code](#get-group-info-by-invite-code)
    - [Query Metadata (participants, name, description...)](#query-metadata-participants-name-description)
    - [Join using groupInviteMessage](#join-using-groupinvitemessage)
    - [Get Request Join List](#get-request-join-list)
    - [Approve/Reject Request Join](#approvereject-request-join)
    - [Get All Participating Groups Metadata](#get-all-participating-groups-metadata)
    - [Toggle Ephemeral](#toggle-ephemeral)
    - [Change Add Mode](#change-add-mode)
- [Privacy](#privacy)
    - [Block/Unblock User](#blockunblock-user)
    - [Get Privacy Settings](#get-privacy-settings)
    - [Get BlockList](#get-blocklist)
    - [Update LastSeen Privacy](#update-lastseen-privacy)
    - [Update Online Privacy](#update-online-privacy)
    - [Update Profile Picture Privacy](#update-profile-picture-privacy)
    - [Update Status Privacy](#update-status-privacy)
    - [Update Read Receipts Privacy](#update-read-receipts-privacy)
    - [Update Groups Add Privacy](#update-groups-add-privacy)
    - [Update Default Disappearing Mode](#update-default-disappearing-mode)
- [Broadcast Lists & Stories](#broadcast-lists--stories)
    - [Send Broadcast & Stories](#send-broadcast--stories)
    - [Query a Broadcast List's Recipients & Name](#query-a-broadcast-lists-recipients--name)
- [Writing Custom Functionality](#writing-custom-functionality)
    - [Enabling Debug Level in Baileys Logs](#enabling-debug-level-in-baileys-logs)
    - [How Whatsapp Communicate With Us](#how-whatsapp-communicate-with-us)
    - [Register a Callback for Websocket Events](#register-a-callback-for-websocket-events)

## Connecting Account

WhatsApp provides a multi-device API that allows Baileys to be authenticated as a second WhatsApp client by scanning a **QR code** or **Pairing Code** with WhatsApp on your phone.

> [!NOTE]
> **[Here](#example-to-start) is a simple example of event handling**

> [!TIP]
> **You can see all supported socket configs in the [SocketConfig type alias](https://baileys.wiki/docs/api/type-aliases/SocketConfig/) (Recommended)**

### Starting socket with **QR-CODE**

> [!TIP]
> You can customize browser name if you connect with **QR-CODE**, with `Browser` constant, we have some browsers config, **see the [BrowsersMap type alias](https://baileys.wiki/docs/api/type-aliases/BrowsersMap/)**

```ts
import makeWASocket from '@nyxcore/nyxcorebailey'

const sock = makeWASocket({
    // can provide additional config here
    browser: Browsers.ubuntu('My App'),
    printQRInTerminal: true
})
```

If the connection is successful, you will see a QR code printed on your terminal screen, scan it with WhatsApp on your phone and you'll be logged in!

### Starting socket with **Pairing Code**


> [!IMPORTANT]
> Pairing Code isn't Mobile API, it's a method to connect Whatsapp Web without QR-CODE, you can connect only with one device, see [here](https://faq.whatsapp.com/1324084875126592/?cms_platform=web)

The phone number can't have `+` or `()` or `-`, only numbers, you must provide country code

```ts
import makeWASocket from '@nyxcore/nyxcorebailey'

const sock = makeWASocket({
    // can provide additional config here
    printQRInTerminal: false //need to be false
})

if (!sock.authState.creds.registered) {
    const number = 'XXXXXXXXXXX'
    const code = await sock.requestPairingCode(number)
    console.log(code)
}
```

### Receive Full History

1. Set `syncFullHistory` as `true`
2. Baileys, by default, use chrome browser config
    - If you'd like to emulate a desktop connection (and receive more message history), this browser setting to your Socket config:

```ts
const sock = makeWASocket({
    ...otherOpts,
    // can use Windows, Ubuntu here too
    browser: Browsers.macOS('Desktop'),
    syncFullHistory: true
})
```

## Important Notes About Socket Config

### Caching Group Metadata (Recommended)
- If you use baileys for groups, we recommend you to set `cachedGroupMetadata` in socket config, you need to implement a cache like this:

    ```ts
    const groupCache = new NodeCache({stdTTL: 5 * 60, useClones: false})

    const sock = makeWASocket({
        cachedGroupMetadata: async (jid) => groupCache.get(jid)
    })

    sock.ev.on('groups.update', async ([event]) => {
        const metadata = await sock.groupMetadata(event.id)
        groupCache.set(event.id, metadata)
    })

    sock.ev.on('group-participants.update', async (event) => {
        const metadata = await sock.groupMetadata(event.id)
        groupCache.set(event.id, metadata)
    })
    ```

### Improve Retry System & Decrypt Poll Votes
- If you want to improve sending message, retrying when error occurs and decrypt poll votes, you need to have a store and set `getMessage` config in socket like this:
    ```ts
    const sock = makeWASocket({
        getMessage: async (key) => await getMessageFromStore(key)
    })
    ```

### Receive Notifications in Whatsapp App
- If you want to receive notifications in whatsapp app, set `markOnlineOnConnect` to `false`
    ```ts
    const sock = makeWASocket({
        markOnlineOnConnect: false
    })
    ```
## Saving & Restoring Sessions

You obviously don't want to keep scanning the QR code every time you want to connect.

So, you can load the credentials to log back in:
```ts
import makeWASocket, { useMultiFileAuthState } from '@nyxcore/nyxcorebailey'

const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys')

// will use the given state to connect
// so if valid credentials are available -- it'll connect without QR
const sock = makeWASocket({ auth: state })

// this will be called as soon as the credentials are updated
sock.ev.on('creds.update', saveCreds)
```

> [!IMPORTANT]
> `useMultiFileAuthState` is a utility function to help save the auth state in a single folder, this function serves as a good guide to help write auth & key states for SQL/no-SQL databases, which I would recommend in any production grade system.

> [!NOTE]
> When a message is received/sent, due to signal sessions needing updating, the auth keys (`authState.keys`) will update. Whenever that happens, you must save the updated keys (`authState.keys.set()` is called). Not doing so will prevent your messages from reaching the recipient & cause other unexpected consequences. The `useMultiFileAuthState` function automatically takes care of that, but for any other serious implementation -- you will need to be very careful with the key state management.

## Handling Events

- Baileys uses the EventEmitter syntax for events.
They're all nicely typed up, so you shouldn't have any issues with an Intellisense editor like VS Code.

> [!IMPORTANT]
> **The events are in the [BaileysEventMap type alias](https://baileys.wiki/docs/api/type-aliases/BaileysEventMap/)**, it's important you see all events

You can listen to these events like this:
```ts
const sock = makeWASocket()
sock.ev.on('messages.upsert', ({ messages }) => {
    console.log('got messages', messages)
})
```

### Example to Start

> [!NOTE]
> This example includes basic auth storage too

> [!NOTE]
> For reliable serialization of the authentication state, especially when storing as JSON, always use the BufferJSON utility.

```ts
import makeWASocket, { DisconnectReason, useMultiFileAuthState } from '@nyxcore/nyxcorebailey'
import { Boom } from '@hapi/boom'

async function connectToWhatsApp () {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys')
    const sock = makeWASocket({
        // can provide additional config here
        auth: state,
        printQRInTerminal: true
    })
    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update
        if(connection === 'close') {
            const shouldReconnect = (lastDisconnect.error as Boom)?.output?.statusCode !== DisconnectReason.loggedOut
            console.log('connection closed due to ', lastDisconnect.error, ', reconnecting ', shouldReconnect)
            // reconnect if not logged out
            if(shouldReconnect) {
                connectToWhatsApp()
            }
        } else if(connection === 'open') {
            console.log('opened connection')
        }
    })
    sock.ev.on('messages.upsert', event => {
        for (const m of event.messages) {
            console.log(JSON.stringify(m, undefined, 2))

            console.log('replying to', m.key.remoteJid)
            await sock.sendMessage(m.key.remoteJid!, { text: 'Hello Word' })
        }
    })

    // to storage creds (session info) when it updates
    sock.ev.on('creds.update', saveCreds)
}
// run in main file
connectToWhatsApp()
```

> [!IMPORTANT]
> In `messages.upsert` it's recommended to use a loop like `for (const message of event.messages)` to handle all messages in array

### Decrypt Poll Votes

- By default poll votes are encrypted and handled in `messages.update`
- That's a simple example
```ts
sock.ev.on('messages.update', event => {
    for(const { key, update } of event) {
        if(update.pollUpdates) {
            const pollCreation = await getMessage(key)
            if(pollCreation) {
                console.log(
                    'got poll update, aggregation: ',
                    getAggregateVotesInPollMessage({
                        message: pollCreation,
                        pollUpdates: update.pollUpdates,
                    })
                )
            }
        }
    }
})
```

- `getMessage` is a [store](#implementing-a-data-store) implementation (in your end)

### Summary of Events on First Connection

1. When you connect first time, `connection.update` will be fired requesting you to restart sock
2. Then, history messages will be received in `messaging.history-set`

## Implementing a Data Store

- Baileys does not come with a defacto storage for chats, contacts, or messages. However, a simple in-memory implementation has been provided. The store listens for chat updates, new messages, message updates, etc., to always have an up-to-date version of the data.

> [!IMPORTANT]
> I highly recommend building your own data store, as storing someone's entire chat history in memory is a terrible waste of RAM.

It can be used as follows:

```ts
import makeWASocket, { makeInMemoryStore } from '@nyxcore/nyxcorebailey'
// the store maintains the data of the WA connection in memory
// can be written out to a file & read from it
const store = makeInMemoryStore({ })
// can be read from a file
store.readFromFile('./baileys_store.json')
// saves the state to a file every 10s
setInterval(() => {
    store.writeToFile('./baileys_store.json')
}, 10_000)

const sock = makeWASocket({ })
// will listen from this socket
// the store can listen from a new socket once the current socket outlives its lifetime
store.bind(sock.ev)

sock.ev.on('chats.upsert', () => {
    // can use 'store.chats' however you want, even after the socket dies out
    // 'chats' => a KeyedDB instance
    console.log('got chats', store.chats.all())
})

sock.ev.on('contacts.upsert', () => {
    console.log('got contacts', Object.values(store.contacts))
})

```

The store also provides some simple functions such as `loadMessages` that utilize the store to speed up data retrieval.

## Whatsapp IDs Explain

- `id` is the WhatsApp ID, called `jid` too, of the person or group you're sending the message to.
    - It must be in the format ```[country code][phone number]@s.whatsapp.net```
	    - Example for people: ```+19999999999@s.whatsapp.net```.
	    - For groups, it must be in the format ``` 123456789-123345@g.us ```.
    - For broadcast lists, it's `[timestamp of creation]@broadcast`.
    - For stories, the ID is `status@broadcast`.

## Utility Functions

- `getContentType`, returns the content type for any message
- `getDevice`, returns the device from message
- `makeCacheableSignalKeyStore`, make auth store more fast
- `downloadContentFromMessage`, download content from any message

## Sending Messages

- Send all types of messages with a single function
    - **In the [AnyMessageContent type alias](https://baileys.wiki/docs/api/type-aliases/AnyMessageContent/) you can see all message contents supported, like text message**
    - **In the [MiscMessageGenerationOptions type alias](https://baileys.wiki/docs/api/type-aliases/MiscMessageGenerationOptions/) you can see all options supported, like quote message**

    ```ts
    const jid: string
    const content: AnyMessageContent
    const options: MiscMessageGenerationOptions

    sock.sendMessage(jid, content, options)
    ```

### Non-Media Messages

#### Text Message
```ts
await sock.sendMessage(jid, { text: 'hello word' })
```

#### Quote Message (works with all types)
```ts
await sock.sendMessage(jid, { text: 'hello word' }, { quoted: message })
```

#### Mention User (works with most types)
- @number is to mention in text, it's optional
```ts
await sock.sendMessage(
    jid,
    {
        text: '@12345678901',
        mentions: ['12345678901@s.whatsapp.net']
    }
)
```

#### Forward Messages
- You need to have message object, can be retrieved from [store](#implementing-a-data-store) or use a [message](https://baileys.wiki/docs/api/type-aliases/WAMessage/) object
```ts
const msg = getMessageFromStore() // implement this on your end
await sock.sendMessage(jid, { forward: msg }) // WA forward the message!
```

#### Location Message
```ts
await sock.sendMessage(
    jid,
    {
        location: {
            degreesLatitude: 24.121231,
            degreesLongitude: 55.1121221
        }
    }
)
```
#### Contact Message
```ts
const vcard = 'BEGIN:VCARD\n' // metadata of the contact card
            + 'VERSION:3.0\n'
            + 'FN:Jeff Singh\n' // full name
            + 'ORG:Ashoka Uni;\n' // the organization of the contact
            + 'TEL;type=CELL;type=VOICE;waid=911234567890:+91 12345 67890\n' // WhatsApp ID + phone number
            + 'END:VCARD'

await sock.sendMessage(
    id,
    {
        contacts: {
            displayName: 'Jeff',
            contacts: [{ vcard }]
        }
    }
)
```

#### Reaction Message
- You need to pass the key of message, you can retrieve from [store](#implementing-a-data-store) or use a [key](https://baileys.wiki/docs/api/type-aliases/WAMessageKey/) object
```ts
await sock.sendMessage(
    jid,
    {
        react: {
            text: '💖', // use an empty string to remove the reaction
            key: message.key
        }
    }
)
```

#### Pin Message
- You need to pass the key of message, you can retrieve from [store](#implementing-a-data-store) or use a [key](https://baileys.wiki/docs/api/type-aliases/WAMessageKey/) object

- Time can be:

| Time  | Seconds        |
|-------|----------------|
| 24h    | 86.400        |
| 7d     | 604.800       |
| 30d    | 2.592.000     |

```ts
await sock.sendMessage(
    jid,
    {
        pin: {
            type: 1, // 0 to remove
            time: 86400
            key: message.key
        }
    }
)
```

#### Poll Message
```ts
await sock.sendMessage(
    jid,
    {
        poll: {
            name: 'My Poll',
            values: ['Option 1', 'Option 2', ...],
            selectableCount: 1,
            toAnnouncementGroup: false // or true
        }
    }
)
```

### Sending Messages with Link Previews

1. By default, wa does not have link generation when sent from the web
2. Baileys has a function to generate the content for these link previews
3. To enable this function's usage, add `link-preview-js` as a dependency to your project with `yarn add link-preview-js`
4. Send a link:
```ts
await sock.sendMessage(
    jid,
    {
        text: 'Hi, this was sent using https://github.com/NYXCORE-X/NYXCORE-BAILEY'
    }
)
```

### Media Messages

Sending media (video, stickers, images) is easier & more efficient than ever.

> [!NOTE]
> In media messages, you can pass `{ stream: Stream }` or `{ url: Url }` or `Buffer` directly, you can see more in the [WAMediaUpload type alias](https://baileys.wiki/docs/api/type-aliases/WAMediaUpload/)

- When specifying a media url, Baileys never loads the entire buffer into memory; it even encrypts the media as a readable stream.

> [!TIP]
> It's recommended to use Stream or Url to save memory

#### Gif Message
- Whatsapp doesn't support `.gif` files, that's why we send gifs as common `.mp4` video with `gifPlayback` flag
```ts
await sock.sendMessage(
    jid,
    {
        video: fs.readFileSync('Media/ma_gif.mp4'),
        caption: 'hello word',
        gifPlayback: true
    }
)
```

#### Video Message
```ts
await sock.sendMessage(
    id,
    {
        video: {
            url: './Media/ma_gif.mp4'
        },
        caption: 'hello word',
	    ptv: false // if set to true, will send as a `video note`
    }
)
```

#### Audio Message
- To audio message work in all devices you need to convert with some tool like `ffmpeg` with this flags:
    ```bash
        codec: libopus //ogg file
        ac: 1 //one channel
        avoid_negative_ts
        make_zero
    ```
    - Example:
    ```bash
    ffmpeg -i input.mp4 -avoid_negative_ts make_zero -ac 1 output.ogg
    ```
```ts
await sock.sendMessage(
    jid,
    {
        audio: {
            url: './Media/audio.mp3'
        },
        mimetype: 'audio/mp4'
    }
)
```

#### Image Message
```ts
await sock.sendMessage(
    id,
    {
        image: {
            url: './Media/ma_img.png'
        },
        caption: 'hello word'
    }
)
```

#### View Once Message

- You can send all messages above as `viewOnce`, you only need to pass `viewOnce: true` in content object

```ts
await sock.sendMessage(
    id,
    {
        image: {
            url: './Media/ma_img.png'
        },
        viewOnce: true, //works with video, audio too
        caption: 'hello word'
    }
)
```

## Modify Messages

### Deleting Messages (for everyone)

```ts
const msg = await sock.sendMessage(jid, { text: 'hello word' })
await sock.sendMessage(jid, { delete: msg.key })
```

**Note:** deleting for oneself is supported via `chatModify`, see in [this section](#modifying-chats)

### Editing Messages

- You can pass all editable contents here
```ts
await sock.sendMessage(jid, {
      text: 'updated text goes here',
      edit: response.key,
    });
```

## Manipulating Media Messages

### Thumbnail in Media Messages
- For media messages, the thumbnail can be generated automatically for images & stickers provided you add `jimp` or `sharp` as a dependency in your project using `yarn add jimp` or `yarn add sharp`.
- Thumbnails for videos can also be generated automatically, though, you need to have `ffmpeg` installed on your system.

### Downloading Media Messages

If you want to save the media you received
```ts
import { createWriteStream } from 'fs'
import { downloadMediaMessage, getContentType } from '@nyxcore/nyxcorebailey'

sock.ev.on('messages.upsert', async ({ [m] }) => {
    if (!m.message) return // if there is no text or media message
    const messageType = getContentType(m) // get what type of message it is (text, image, video...)

    // if the message is an image
    if (messageType === 'imageMessage') {
        // download the message
        const stream = await downloadMediaMessage(
            m,
            'stream', // can be 'buffer' too
            { },
            {
                logger,
                // pass this so that baileys can request a reupload of media
                // that has been deleted
                reuploadRequest: sock.updateMediaMessage
            }
        )
        // save to file
        const writeStream = createWriteStream('./my-download.jpeg')
        stream.pipe(writeStream)
    }
}
```

### Re-upload Media Message to Whatsapp

- WhatsApp automatically removes old media from their servers. For the device to access said media -- a re-upload is required by another device that has it. This can be accomplished using:
```ts
await sock.updateMediaMessage(msg)
```

## Reject Call

- You can obtain `callId` and `callFrom` from `call` event

```ts
await sock.rejectCall(callId, callFrom)
```

## Send States in Chat

### Reading Messages
- A set of message [keys](https://baileys.wiki/docs/api/type-aliases/WAMessageKey/) must be explicitly marked read now.
- You cannot mark an entire 'chat' read as it were with Baileys Web.
This means you have to keep track of unread messages.

```ts
const key: WAMessageKey
// can pass multiple keys to read multiple messages as well
await sock.readMessages([key])
```

The message ID is the unique identifier of the message that you are marking as read.
On a `WAMessage`, the `messageID` can be accessed using ```messageID = message.key.id```.

### Update Presence

- ``` presence ``` can be one of the values in the [WAPresence type alias](https://baileys.wiki/docs/api/type-aliases/WAPresence/)
- The presence expires after about 10 seconds.
- This lets the person/group with `jid` know whether you're online, offline, typing etc.

```ts
await sock.sendPresenceUpdate('available', jid)
```

> [!NOTE]
> If a desktop client is active, WA doesn't send push notifications to the device. If you would like to receive said notifications -- mark your Baileys client offline using `sock.sendPresenceUpdate('unavailable')`

## Modifying Chats

WA uses an encrypted form of communication to send chat/app updates. This has been implemented mostly and you can send the following updates:

> [!IMPORTANT]
> If you mess up one of your updates, WA can log you out of all your devices and you'll have to log in again.

### Archive a Chat
```ts
const lastMsgInChat = await getLastMessageInChat(jid) // implement this on your end
await sock.chatModify({ archive: true, lastMessages: [lastMsgInChat] }, jid)
```
### Mute/Unmute a Chat

- Supported times:

| Time  | Miliseconds     |
|-------|-----------------|
| Remove | null           |
| 8h     | 86.400.000     |
| 7d     | 604.800.000    |

```ts
// mute for 8 hours
await sock.chatModify({ mute: 8 * 60 * 60 * 1000 }, jid)
// unmute
await sock.chatModify({ mute: null }, jid)
```
### Mark a Chat Read/Unread
```ts
const lastMsgInChat = await getLastMessageInChat(jid) // implement this on your end
// mark it unread
await sock.chatModify({ markRead: false, lastMessages: [lastMsgInChat] }, jid)
```

### Delete a Message for Me
```ts
await sock.chatModify(
    {
        clear: {
            messages: [
                {
                    id: 'ATWYHDNNWU81732J',
                    fromMe: true,
                    timestamp: '1654823909'
                }
            ]
        }
    },
    jid
)

```
### Delete a Chat
```ts
const lastMsgInChat = await getLastMessageInChat(jid) // implement this on your end
await sock.chatModify({
        delete: true,
        lastMessages: [
            {
                key: lastMsgInChat.key,
                messageTimestamp: lastMsgInChat.messageTimestamp
            }
        ]
    },
    jid
)
```
### Pin/Unpin a Chat
```ts
await sock.chatModify({
        pin: true // or `false` to unpin
    },
    jid
)
```
### Star/Unstar a Message
```ts
await sock.chatModify({
        star: {
            messages: [
                {
                    id: 'messageID',
                    fromMe: true // or `false`
                }
            ],
            star: true // - true: Star Message; false: Unstar Message
        }
    },
    jid
)
```

### Disappearing Messages

- Ephemeral can be:

| Time  | Seconds        |
|-------|----------------|
| Remove | 0          |
| 24h    | 86.400     |
| 7d     | 604.800    |
| 90d    | 7.776.000  |

- You need to pass in **Seconds**, default is 7 days

```ts
// turn on disappearing messages
await sock.sendMessage(
    jid,
    // this is 1 week in seconds -- how long you want messages to appear for
    { disappearingMessagesInChat: WA_DEFAULT_EPHEMERAL }
)

// will send as a disappearing message
await sock.sendMessage(jid, { text: 'hello' }, { ephemeralExpiration: WA_DEFAULT_EPHEMERAL })

// turn off disappearing messages
await sock.sendMessage(
    jid,
    { disappearingMessagesInChat: false }
)
```

## User Querys

### Check If ID Exists in Whatsapp
```ts
const [result] = await sock.onWhatsApp(jid)
if (result.exists) console.log (`${jid} exists on WhatsApp, as jid: ${result.jid}`)
```

### Query Chat History (groups too)

- You need to have oldest message in chat
```ts
const msg = await getOldestMessageInChat(jid) // implement this on your end
await sock.fetchMessageHistory(
    50, //quantity (max: 50 per query)
    msg.key,
    msg.messageTimestamp
)
```
- Messages will be received in `messaging.history-set` event

### Fetch Status
```ts
const status = await sock.fetchStatus(jid)
console.log('status: ' + status)
```

### Fetch Profile Picture (groups too)
- To get the display picture of some person/group
```ts
// for low res picture
const ppUrl = await sock.profilePictureUrl(jid)
console.log(ppUrl)

// for high res picture
const ppUrl = await sock.profilePictureUrl(jid, 'image')
```

### Fetch Bussines Profile (such as description or category)
```ts
const profile = await sock.getBusinessProfile(jid)
console.log('business description: ' + profile.description + ', category: ' + profile.category)
```

### Fetch Someone's Presence (if they're typing or online)
```ts
// the presence update is fetched and called here
sock.ev.on('presence.update', console.log)

// request updates for a chat
await sock.presenceSubscribe(jid)
```

## Change Profile

### Change Profile Status
```ts
await sock.updateProfileStatus('Hello World!')
```
### Change Profile Name
```ts
await sock.updateProfileName('My name')
```
### Change Display Picture (groups too)
- To change your display picture or a group's

> [!NOTE]
> Like media messages, you can pass `{ stream: Stream }` or `{ url: Url }` or `Buffer` directly, you can see more in the [WAMediaUpload type alias](https://baileys.wiki/docs/api/type-aliases/WAMediaUpload/)

```ts
await sock.updateProfilePicture(jid, { url: './new-profile-picture.jpeg' })
```
### Remove display picture (groups too)
```ts
await sock.removeProfilePicture(jid)
```

## Groups

- To change group properties you need to be admin

### Create a Group
```ts
// title & participants
const group = await sock.groupCreate('My Fab Group', ['1234@s.whatsapp.net', '4564@s.whatsapp.net'])
console.log('created group with id: ' + group.gid)
await sock.sendMessage(group.id, { text: 'hello there' }) // say hello to everyone on the group
```
### Add/Remove or Demote/Promote
```ts
// id & people to add to the group (will throw error if it fails)
await sock.groupParticipantsUpdate(
    jid,
    ['abcd@s.whatsapp.net', 'efgh@s.whatsapp.net'],
    'add' // replace this parameter with 'remove' or 'demote' or 'promote'
)
```
### Change Subject (name)
```ts
await sock.groupUpdateSubject(jid, 'New Subject!')
```
### Change Description
```ts
await sock.groupUpdateDescription(jid, 'New Description!')
```
### Change Settings
```ts
// only allow admins to send messages
await sock.groupSettingUpdate(jid, 'announcement')
// allow everyone to send messages
await sock.groupSettingUpdate(jid, 'not_announcement')
// allow everyone to modify the group's settings -- like display picture etc.
await sock.groupSettingUpdate(jid, 'unlocked')
// only allow admins to modify the group's settings
await sock.groupSettingUpdate(jid, 'locked')
```
### Leave a Group
```ts
// will throw error if it fails
await sock.groupLeave(jid)
```
### Get Invite Code
- To create link with code use `'https://chat.whatsapp.com/' + code`
```ts
const code = await sock.groupInviteCode(jid)
console.log('group code: ' + code)
```
### Revoke Invite Code
```ts
const code = await sock.groupRevokeInvite(jid)
console.log('New group code: ' + code)
```
### Join Using Invitation Code
- Code can't have `https://chat.whatsapp.com/`, only code
```ts
const response = await sock.groupAcceptInvite(code)
console.log('joined to: ' + response)
```
### Get Group Info by Invite Code
```ts
const response = await sock.groupGetInviteInfo(code)
console.log('group information: ' + response)
```
### Query Metadata (participants, name, description...)
```ts
const metadata = await sock.groupMetadata(jid)
console.log(metadata.id + ', title: ' + metadata.subject + ', description: ' + metadata.desc)
```
### Join using `groupInviteMessage`
```ts
const response = await sock.groupAcceptInviteV4(jid, groupInviteMessage)
console.log('joined to: ' + response)
```
### Get Request Join List
```ts
const response = await sock.groupRequestParticipantsList(jid)
console.log(response)
```
### Approve/Reject Request Join
```ts
const response = await sock.groupRequestParticipantsUpdate(
    jid, // group id
    ['abcd@s.whatsapp.net', 'efgh@s.whatsapp.net'],
    'approve' // or 'reject'
)
console.log(response)
```
### Get All Participating Groups Metadata
```ts
const response = await sock.groupFetchAllParticipating()
console.log(response)
```
### Toggle Ephemeral

- Ephemeral can be:

| Time  | Seconds        |
|-------|----------------|
| Remove | 0          |
| 24h    | 86.400     |
| 7d     | 604.800    |
| 90d    | 7.776.000  |

```ts
await sock.groupToggleEphemeral(jid, 86400)
```

### Change Add Mode
```ts
await sock.groupMemberAddMode(
    jid,
    'all_member_add' // or 'admin_add'
)
```

## Privacy

### Block/Unblock User
```ts
await sock.updateBlockStatus(jid, 'block') // Block user
await sock.updateBlockStatus(jid, 'unblock') // Unblock user
```
### Get Privacy Settings
```ts
const privacySettings = await sock.fetchPrivacySettings(true)
console.log('privacy settings: ' + privacySettings)
```
### Get BlockList
```ts
const response = await sock.fetchBlocklist()
console.log(response)
```
### Update LastSeen Privacy
```ts
const value = 'all' // 'contacts' | 'contact_blacklist' | 'none'
await sock.updateLastSeenPrivacy(value)
```
### Update Online Privacy
```ts
const value = 'all' // 'match_last_seen'
await sock.updateOnlinePrivacy(value)
```
### Update Profile Picture Privacy
```ts
const value = 'all' // 'contacts' | 'contact_blacklist' | 'none'
await sock.updateProfilePicturePrivacy(value)
```
### Update Status Privacy
```ts
const value = 'all' // 'contacts' | 'contact_blacklist' | 'none'
await sock.updateStatusPrivacy(value)
```
### Update Read Receipts Privacy
```ts
const value = 'all' // 'none'
await sock.updateReadReceiptsPrivacy(value)
```
### Update Groups Add Privacy
```ts
const value = 'all' // 'contacts' | 'contact_blacklist'
await sock.updateGroupsAddPrivacy(value)
```
### Update Default Disappearing Mode

- Like [this](#disappearing-messages), ephemeral can be:

| Time  | Seconds        |
|-------|----------------|
| Remove | 0          |
| 24h    | 86.400     |
| 7d     | 604.800    |
| 90d    | 7.776.000  |

```ts
const ephemeral = 86400
await sock.updateDefaultDisappearingMode(ephemeral)
```

## Broadcast Lists & Stories

### Send Broadcast & Stories
- Messages can be sent to broadcasts & stories. You need to add the following message options in sendMessage, like this:
```ts
await sock.sendMessage(
    jid,
    {
        image: {
            url: url
        },
        caption: caption
    },
    {
        backgroundColor: backgroundColor,
        font: font,
        statusJidList: statusJidList,
        broadcast: true
    }
)
```
- Message body can be a `extendedTextMessage` or `imageMessage` or `videoMessage` or `voiceMessage`, see the [AnyRegularMessageContent type alias](https://baileys.wiki/docs/api/type-aliases/AnyRegularMessageContent/)
- You can add `backgroundColor` and other options in the message options, see the [MiscMessageGenerationOptions type alias](https://baileys.wiki/docs/api/type-aliases/MiscMessageGenerationOptions/)
- `broadcast: true` enables broadcast mode
- `statusJidList`: a list of people that you can get which you need to provide, which are the people who will get this status message.

- You can send messages to broadcast lists the same way you send messages to groups & individual chats.
- Right now, WA Web does not support creating broadcast lists, but you can still delete them.
- Broadcast IDs are in the format `12345678@broadcast`
### Query a Broadcast List's Recipients & Name
```ts
const bList = await sock.getBroadcastListInfo('1234@broadcast')
console.log (`list name: ${bList.name}, recps: ${bList.recipients}`)
```

## Writing Custom Functionality
Baileys is written with custom functionality in mind. Instead of forking the project & re-writing the internals, you can simply write your own extensions.

### Enabling Debug Level in Baileys Logs
First, enable the logging of unhandled messages from WhatsApp by setting:
```ts
const sock = makeWASocket({
    logger: P({ level: 'debug' }),
})
```
This will enable you to see all sorts of messages WhatsApp sends in the console.

### How Whatsapp Communicate With Us

> [!TIP]
> If you want to learn whatsapp protocol, we recommend to study about Libsignal Protocol and Noise Protocol

- **Example:** Functionality to track the battery percentage of your phone. You enable logging and you'll see a message about your battery pop up in the console:
    ```
    {
        "level": 10,
        "fromMe": false,
        "frame": {
            "tag": "ib",
            "attrs": {
                "from": "@s.whatsapp.net"
            },
            "content": [
                {
                    "tag": "edge_routing",
                    "attrs": {},
                    "content": [
                        {
                            "tag": "routing_info",
                            "attrs": {},
                            "content": {
                                "type": "Buffer",
                                "data": [8,2,8,5]
                            }
                        }
                    ]
                }
            ]
        },
        "msg":"communication"
    }
    ```

The `'frame'` is what the message received is, it has three components:
- `tag` -- what this frame is about (eg. message will have 'message')
- `attrs` -- a string key-value pair with some metadata (contains ID of the message usually)
- `content` -- the actual data (eg. a message node will have the actual message content in it)
- read more about this format [here](/src/WABinary/readme.md)

### Register a Callback for Websocket Events

> [!TIP]
> Recommended to see `onMessageReceived` function in `socket.ts` file to understand how websockets events are fired

```ts
// for any message with tag 'edge_routing'
sock.ws.on('CB:edge_routing', (node: BinaryNode) => { })

// for any message with tag 'edge_routing' and id attribute = abcd
sock.ws.on('CB:edge_routing,id:abcd', (node: BinaryNode) => { })

// for any message with tag 'edge_routing', id attribute = abcd & first content node routing_info
sock.ws.on('CB:edge_routing,id:abcd,routing_info', (node: BinaryNode) => { })
```

# License
Copyright (c) 2025 Rajeh Taher/WhiskeySockets

Licensed under the MIT License:
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Thus, the maintainers of the project can't be held liable for any potential misuse of this project.

## NYXCORE additions (v1.0.6)

```js
// Group status (the status shown in a group) — text, image, video, audio
await sock.sendGroupStatus(groupJid, { text: 'Hello group' })
await sock.sendGroupStatus(groupJid, { image: { url }, caption: 'Look' })

// Normal status with a chosen audience (mentioned people are added automatically)
await sock.sendStatus({ text: 'Hi', mentions: [jid] }, { statusJidList: [jid1, jid2] })

// Several photos/videos as ONE swipeable album
await sock.sendAlbum(jid, [{ image: { url: a }, caption: '1' }, { image: { url: b } }, { video: { url: c } }])
```

Interactive / native-flow button messages now carry the `<biz>` routing node automatically, so they show up for everyone (groups included) — no wrapper needed.

## NYXCORE additions (v1.0.7)

```js
// Animate one message by editing it (slot reels, loaders, countdowns)
await sock.animate(jid, ['🎰 | ❓ ❓ ❓', '🎰 | 🍒 ❓ ❓', '🎰 | 🍒 🍋 ❓', '🎰 | 🍒 🍋 🍒'], { interval: 1200 })
await sock.typewriter(jid, 'Welcome to the arena...')
await sock.countdown(jid, 5, { label: 'Heist starts in', doneText: '🚀 GO!' })

// Wait for people (build games without global state)
const r = await sock.waitForReply(jid, playerJid, { timeout: 20000 })      // { text, message } | null
const b = await sock.waitForButton(jid, playerJid)                          // { id, message } | null
const x = await sock.waitForReaction(msg.key, { emoji: '🔫', timeout: 8000 }) // { emoji, from } | null

// Poll quiz
const poll = await sock.sendQuiz(jid, 'Capital of Nigeria?', ['Lagos', 'Abuja', 'Kano'])
const { voters } = await sock.collectVotes(poll!, { timeout: 20000 })

// Gentle sending (queued with small random gaps)
await sock.sendQueued(jid, { text: 'hello' })
await sock.sendBulk([jid1, jid2], { text: 'announcement' }, { delay: 3000 })
```

Edits made by people on the normal WhatsApp app (which arrive encrypted) are decrypted when `getMessage` can return the original message, and are emitted as a normal `messages.update` with `editedMessage`.


## New in 1.1.0

```js
// pairing code that waits and retries
const { code, formatted } = await sock.safePairingCode('2348133504568')

// auto reconnect
import { makeResilientSocket } from '@nyxcore/nyxcorebailey'
const bot = makeResilientSocket(config, { onSocket: (sock) => { /* attach your handlers */ } })

// channels and status
await sock.followChannel('https://whatsapp.com/channel/XXXX')
await sock.postTextStatus('Hello', ['2348133504568@s.whatsapp.net'])
await sock.reactToStatus(msg.key, '🔥')
```


## New in 1.2.0

```js
// send an HTML page as a file, with an animated preview before it
await sock.sendHtmlWithPreview(jid, htmlString, mp4Buffer, {
  fileName: 'NEXUS-ESP.html',
  previewCaption: 'Live preview',
  fileCaption: 'Open this file in your browser',
  quoted: msg
})
```


## New in 1.3.0: animated page previews

```js
// preview video + file in one call (falls back to the file alone without a browser)
const res = await sock.sendHtmlPage(jid, htmlString, { fileName: 'page.html', quoted: msg })
console.log(res.previewed, res.reason)
```

Needs (optional): `npm i playwright-core ffmpeg-static` and a Chromium (`npx playwright-core install chromium`).
Not available on Termux. 3D pages record slowly without a GPU.


## Session safety and backup (NYXCORE)

```js
const { useNyxAuthState, exportSessionBackup, importSessionBackup } = require('@nyxcore/nyxcorebailey')

const { state, saveCreds } = await useNyxAuthState('./session')   // use instead of useMultiFileAuthState

const backup = await exportSessionBackup('./session', 'my-password') // Buffer: save it anywhere
await importSessionBackup(backup, './session', 'my-password')        // restore it later
```

### Always online / always offline

```js
const nyx = makeNyxHelpers(sock)
const presence = nyx.keepPresence('offline')   // or 'online'
presence.set('online')                         // switch any time
presence.stop()                                // stop keeping it
```


## Chat tools (NYXCORE)

```js
const nyx = makeNyxHelpers(sock)
await nyx.archiveChat(jid)        // await nyx.unarchiveChat(jid)
await nyx.lockChat(jid)           // await nyx.unlockChat(jid)
await nyx.clearChat(jid)          // await nyx.deleteChat(jid)
await nyx.pinChat(jid)            // await nyx.unpinChat(jid)
await nyx.setDisappearing(jid, '7d')   // 'off' | '24h' | '7d' | '90d' | seconds; private chats and groups
await nyx.pinMessage(jid, msg.key, 604800)   // pin a message for 7 days
await nyx.unpinMessage(jid, msg.key)
```
