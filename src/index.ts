import makeWASocket from './Socket/index'

export * from '../WAProto/index.js'
export * from './Utils/index'
export * from './Types/index'
export * from './Defaults/index'
export * from './WABinary/index'
export * from './WAM/index'
export * from './WAUSync/index'

export {
	disappearingSeconds,
	buttonChoices,
	formatPairingCode,
	getViewOnceText,
	interactiveButton,
	makeJsonFileScheduleStore,
	makeNyxHelpers,
	normalizePhone,
	parseButtonReply,
	parseChannelInvite,
	parseDelay,
	resolveScheduleTime,
	SCHEDULE_MAX_AHEAD_MS
} from './Socket/nyx-helpers'
export type {
	ButtonReply,
	DisappearingDuration,
	InteractiveButton,
	ListRow,
	ListSection,
	NyxHelpers,
	ScheduledMessage,
	ScheduleOptions,
	ScheduleStore,
	SendButtonsOptions,
	SendListOptions,
	SendViewOnceTextOptions,
	SetScheduleStoreOptions
} from './Socket/nyx-helpers'
export { makeResilientSocket, backoffDelay } from './Socket/nyx-resilient'
export type WASocket = ReturnType<typeof makeWASocket>
export { makeWASocket }
export default makeWASocket
