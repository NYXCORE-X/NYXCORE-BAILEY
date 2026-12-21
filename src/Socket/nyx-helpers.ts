/**
 * NYXCORE helpers: one object with everything extra, built from small modules in ./nyx:
 *   pairing      safePairingCode
 *   channels     followChannel, unfollowChannel, reactToChannelPost
 *   status       postTextStatus, postMediaStatus, postStatusWithMentions, viewStatus, reactToStatus
 *   groupStatus  postGroupTextStatus, postGroupMediaStatus, deleteGroupStatus, groupStatusInfo
 *   stickerPack  sendStickerPack
 *   soundSticker sendSoundSticker, downloadSoundStickerAudio, getSoundSticker, isSoundSticker
 *   polls        pollResults, votePoll
 *   payments     requestPayment
 *   view once    sendViewOnceText (+ getViewOnceText)
 *   schedule     scheduleMessage, listScheduled, cancelScheduled, setScheduleStore
 *   buttons      sendButtons, sendList, askButtons, sendConfirm (+ parseButtonReply, interactiveButton)
 *   chats        archiveChat, unarchiveChat, lockChat, unlockChat, clearChat, deleteChat, pinChat, unpinChat,
 *                muteChat, unmuteChat, markChatRead, markChatUnread, setDisappearing, pinMessage, unpinMessage
 *   presence     keepPresence (always online / always offline)
 *   health       startDeafWatch (detects a connected but deaf session)
 *   humanize     humanSend (queue + jitter + typing + per-chat limit; anti-ban)
 *   html         sendHtmlFile, sendAnimatedPreview, sendHtmlWithPreview, sendHtmlPage,
 *                renderHtmlPreview, canRenderHtmlPreview
 *
 * Everything here only calls methods that already exist on the socket, so it
 * cannot change the behaviour of the core protocol code.
 */
import { canRenderHtmlPreview, renderHtmlPreview } from '../Utils/html-preview'
import { makeButtons } from './nyx/buttons'
import { makeCalls } from './nyx/calls'
import { makeCards } from './nyx/cards'
import { makeChannels } from './nyx/channels'
import { makeChatTools } from './nyx/chats'
import { makeChatTheme } from './nyx/chatTheme'
import { makeFun } from './nyx/fun'
import { makeGroupStatus } from './nyx/groupStatus'
import { makeHealth } from './nyx/health'
import { makeHtml } from './nyx/html'
import { makeHumanizer } from './nyx/humanize'
import { makePairing } from './nyx/pairing'
import { makePayments } from './nyx/payments'
import { makePolls } from './nyx/polls'
import { makePresence } from './nyx/presence'
import { makeSchedule } from './nyx/schedule'
import { type AnySock, formatPairingCode, normalizePhone, parseChannelInvite } from './nyx/shared'
import { makeSlides } from './nyx/slides'
import { makeSoundSticker } from './nyx/soundSticker'
import { makeStatus } from './nyx/status'
import { makeStickerPack } from './nyx/stickerPack'
import { makeViewOnceText } from './nyx/viewOnceText'

export { formatPairingCode, normalizePhone, parseChannelInvite }
export type { SafePairingOptions } from './nyx/shared'
export type { ArticleCardOptions } from './nyx/cards'
export type {
	LiveTickerOptions,
	PollGameOptions,
	PollGameQuestion,
	PollGameResult,
	TimedMessageResult
} from './nyx/fun'
export { buttonChoices, interactiveButton, parseButtonReply } from './nyx/buttons'
export { getViewOnceText } from './nyx/viewOnceText'
export { makeJsonFileScheduleStore, parseDelay, resolveScheduleTime, SCHEDULE_MAX_AHEAD_MS } from './nyx/schedule'
export type { ScheduledMessage, ScheduleOptions, ScheduleStore, SetScheduleStoreOptions } from './nyx/schedule'
export type { SendViewOnceTextOptions } from './nyx/viewOnceText'
export type {
	ButtonReply,
	InteractiveButton,
	ListRow,
	ListSection,
	SendButtonsOptions,
	SendListOptions
} from './nyx/buttons'
export type { SendSlidesOptions, Slide, SlideButton } from './nyx/slides'
export type { DisappearingDuration } from './nyx/chats'
export { disappearingSeconds } from './nyx/chats'
export { ANTI_BAN_TIPS } from './nyx/humanize'

export const makeNyxHelpers = (sock: AnySock) => ({
	...makePairing(sock),
	...makeChannels(sock),
	...makeStatus(sock),
	...makeGroupStatus(sock),
	...makeStickerPack(sock),
	...makeSoundSticker(sock),
	...makeChatTheme(sock),
	...makePolls(sock),
	...makePayments(sock),
	...makeCards(sock),
	...makeSlides(sock),
	...makeButtons(sock),
	...makeFun(sock),
	...makeViewOnceText(sock),
	...makeSchedule(sock),
	...makeCalls(sock),
	...makeChatTools(sock),
	...makePresence(sock),
	...makeHealth(sock),
	...makeHumanizer(sock),
	...makeHtml(sock),
	renderHtmlPreview,
	canRenderHtmlPreview
})

export type NyxHelpers = ReturnType<typeof makeNyxHelpers>
