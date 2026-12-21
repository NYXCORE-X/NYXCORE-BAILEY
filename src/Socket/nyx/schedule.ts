/**
 * Scheduled messages, for private chats, groups AND channels.
 *
 *   const s = await sock.scheduleMessage(jid, { text: 'Good morning!' }, '10m')        // in 10 minutes
 *   await sock.scheduleMessage(groupJid, { image: { url } }, new Date('2026-12-25T08:00:00Z'))
 *   await sock.scheduleMessage('1203...@newsletter', { text: 'New post' }, Date.now() + 3_600_000)
 *   sock.listScheduled(jid?)        // what is waiting
 *   sock.cancelScheduled(s.id)      // true when it was waiting
 *
 * WhatsApp's own "schedule message" feature (10 minutes to 14 days ahead, one-to-one and group chats) keeps the
 * message on WhatsApp's servers. Its wire format is not public, so this is a bot-side scheduler: it keeps the
 * message and sends it with sendMessage at the right time. It therefore only sends while your bot is running.
 * Give it a store (`sock.setScheduleStore(...)`, or the ready-made `makeJsonFileScheduleStore(path)`) and waiting
 * messages survive a restart.
 *
 * Content must be plain JSON (use `{ url }` for media) to be saved by a store. Buffers are saved as base64.
 */
import { promises as fs } from 'fs'
import { BufferJSON } from '../../Utils/generics'
import type { AnySock } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** WhatsApp's own limit, used here as the default for how far ahead a message may be scheduled. */
export const SCHEDULE_MAX_AHEAD_MS = 14 * 24 * 60 * 60 * 1000
const MAX_TIMER_MS = 2 ** 31 - 1
const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }

export interface ScheduledMessage {
	id: string
	jid: string
	content: any
	/** options passed to sendMessage (quoted is not kept) */
	sendOptions?: any
	/** when it will be sent, epoch ms */
	sendAt: number
	createdAt: number
}

export interface ScheduleStore {
	load(): Promise<ScheduledMessage[]> | ScheduledMessage[]
	save(list: ScheduledMessage[]): Promise<void> | void
}

export interface ScheduleOptions {
	/** passed to sendMessage when it is sent */
	sendOptions?: any
	/** soonest allowed, ms from now (default 1000) */
	minAheadMs?: number
	/** furthest allowed, ms from now (default 14 days, like WhatsApp) */
	maxAheadMs?: number
	/** extra tries when sending fails, e.g. the connection is down (default 2) */
	retries?: number
	/** wait between tries, ms (default 5000) */
	retryDelayMs?: number
	onSent?: (sent: any, item: ScheduledMessage) => void
	onError?: (error: Error, item: ScheduledMessage) => void
}

export interface SetScheduleStoreOptions {
	/** what to do with messages whose time passed while the bot was off: 'send' (default) or 'drop' */
	missed?: 'send' | 'drop'
}

/** "10m", "2h", "1d12h", "30s", "1w" -> ms. Returns null when it is not a duration. */
export const parseDelay = (input: string): number | null => {
	const text = String(input ?? '')
		.trim()
		.toLowerCase()
		.replace(/\s+/g, '')
	if (!text) return null
	const re = /(\d+(?:\.\d+)?)(ms|s|m|h|d|w)/g
	let total = 0
	let used = 0
	let match: RegExpExecArray | null
	while ((match = re.exec(text))) {
		total += parseFloat(match[1]!) * UNITS[match[2]!]!
		used += match[0].length
	}

	return used === text.length && total > 0 ? Math.round(total) : null
}

/** A Date, an epoch in ms, a delay such as "10m", or a date string -> epoch ms. Throws on anything else. */
export const resolveScheduleTime = (when: Date | number | string, now = Date.now()): number => {
	if (when instanceof Date) {
		const t = when.getTime()
		if (Number.isNaN(t)) throw new Error('That date is not valid.')
		return t
	}

	if (typeof when === 'number') {
		if (!Number.isFinite(when)) throw new Error('That time is not valid.')
		return when
	}

	const delay = parseDelay(when)
	if (delay !== null) return now + delay
	const parsed = Date.parse(String(when))
	if (Number.isNaN(parsed))
		throw new Error('Use a Date, a time in ms, a delay like "10m" or a date like 2026-12-25T08:00:00Z.')
	return parsed
}

let counter = 0
const newId = () =>
	`sch_${Date.now().toString(36)}${(counter++ % 1296).toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** Keeps the waiting messages in a JSON file. Use with sock.setScheduleStore(...). */
export const makeJsonFileScheduleStore = (path: string): ScheduleStore => ({
	async load() {
		try {
			const raw = await fs.readFile(path, 'utf8')
			const list = JSON.parse(raw, BufferJSON.reviver)
			return Array.isArray(list) ? list : []
		} catch {
			return []
		}
	},
	async save(list) {
		const tmp = `${path}.tmp`
		await fs.writeFile(tmp, JSON.stringify(list, BufferJSON.replacer, 2))
		await fs.rename(tmp, path)
	}
})

export const makeSchedule = (sock: AnySock) => {
	const items = new Map<
		string,
		{ item: ScheduledMessage; opts: ScheduleOptions; timer?: ReturnType<typeof setTimeout> }
	>()
	let store: ScheduleStore | undefined

	const persist = async () => {
		if (!store) return
		try {
			await store.save([...items.values()].map(e => e.item))
		} catch (error: any) {
			sock.logger?.warn?.({ err: error?.message }, 'scheduled messages could not be saved')
		}
	}

	const finish = async (id: string) => {
		const entry = items.get(id)
		if (entry?.timer) clearTimeout(entry.timer)
		items.delete(id)
		await persist()
	}

	const arm = (id: string) => {
		const entry = items.get(id)
		if (!entry) return
		const wait = Math.max(0, entry.item.sendAt - Date.now())
		// setTimeout cannot wait longer than ~24 days, so a long wait is done in steps
		entry.timer = setTimeout(() => (wait > MAX_TIMER_MS ? arm(id) : void fire(id)), Math.min(wait, MAX_TIMER_MS))
		;(entry.timer as any).unref?.()
	}

	const fire = async (id: string) => {
		const entry = items.get(id)
		if (!entry) return
		const { item, opts } = entry
		const tries = 1 + Math.max(0, opts.retries ?? 2)
		let lastError: any
		for (let attempt = 0; attempt < tries; attempt++) {
			if (!items.has(id)) return // cancelled while waiting to retry
			try {
				const sent = await sock.sendMessage(item.jid, item.content, item.sendOptions)
				await finish(id)
				opts.onSent?.(sent, item)
				return
			} catch (error: any) {
				lastError = error
				if (attempt < tries - 1) await new Promise(r => setTimeout(r, opts.retryDelayMs ?? 5000))
			}
		}

		await finish(id)
		const error = lastError instanceof Error ? lastError : new Error(String(lastError))
		sock.logger?.warn?.({ err: error.message, id }, 'scheduled message could not be sent')
		opts.onError?.(error, item)
	}

	/** Schedule `content` for `jid` (a user, a group or a channel). `when`: Date, epoch ms, "10m" or a date string. */
	const scheduleMessage = async (
		jid: string,
		content: any,
		when: Date | number | string,
		opts: ScheduleOptions = {}
	): Promise<ScheduledMessage> => {
		if (!jid || typeof jid !== 'string' || !jid.includes('@')) throw new Error('Give the chat id to send to.')
		if (!content || typeof content !== 'object') throw new Error('Give the message content, e.g. { text: "hi" }.')
		const now = Date.now()
		const sendAt = resolveScheduleTime(when, now)
		const minAhead = opts.minAheadMs ?? 1000
		const maxAhead = opts.maxAheadMs ?? SCHEDULE_MAX_AHEAD_MS
		if (sendAt - now < minAhead) throw new Error('That time is too soon. Pick a time a little later.')
		if (sendAt - now > maxAhead) {
			throw new Error(
				`That is too far ahead. The most is ${Math.round(maxAhead / 86_400_000)} days (maxAheadMs changes it).`
			)
		}

		const sendOptions = opts.sendOptions ? { ...opts.sendOptions } : undefined
		if (sendOptions) delete sendOptions.quoted // a quoted message cannot be saved
		const item: ScheduledMessage = { id: newId(), jid, content, sendOptions, sendAt, createdAt: now }
		items.set(item.id, { item, opts })
		arm(item.id)
		await persist()
		return item
	}

	/** Messages that are waiting, soonest first. Pass a jid to list one chat. */
	const listScheduled = (jid?: string): ScheduledMessage[] =>
		[...items.values()]
			.map(e => e.item)
			.filter(i => !jid || i.jid === jid)
			.sort((a, b) => a.sendAt - b.sendAt)

	/** Cancel one waiting message. Returns true when it was waiting. */
	const cancelScheduled = async (id: string): Promise<boolean> => {
		if (!items.has(id)) return false
		await finish(id)
		return true
	}

	/** Cancel every waiting message, or only those of one chat. Returns how many were cancelled. */
	const cancelAllScheduled = async (jid?: string): Promise<number> => {
		const ids = listScheduled(jid).map(i => i.id)
		for (const id of ids) {
			const entry = items.get(id)
			if (entry?.timer) clearTimeout(entry.timer)
			items.delete(id)
		}

		if (ids.length) await persist()
		return ids.length
	}

	/**
	 * Keep waiting messages in a store so they survive a restart. Loads what the store holds and arms it.
	 * Returns how many were loaded.
	 */
	const setScheduleStore = async (newStore: ScheduleStore, opts: SetScheduleStoreOptions = {}): Promise<number> => {
		store = newStore
		let loaded = 0
		const list = (await newStore.load()) || []
		for (const item of list) {
			if (!item?.id || !item.jid || !item.content || items.has(item.id)) continue
			if (item.sendAt <= Date.now() && opts.missed === 'drop') continue
			items.set(item.id, { item, opts: {} })
			arm(item.id)
			loaded++
		}

		await persist()
		return loaded
	}

	return { scheduleMessage, listScheduled, cancelScheduled, cancelAllScheduled, setScheduleStore }
}
