import type { AnySock } from './shared'

export interface HumanSendOptions {
	/** show "typing..." before sending. Default true */
	typing?: boolean
	/** minimum gap between two sends from this socket, ms. Default 1200 */
	minGapMs?: number
	/** random extra wait added to the gap, ms. Default 800 */
	jitterMs?: number
	/** at most this many messages to the same chat per minute (extra ones wait). Default 20 */
	perChatPerMinute?: number
	/** options passed to sendMessage (quoted, etc.) */
	sendOptions?: any
}

export const ANTI_BAN_TIPS = [
	'Let a new number rest 2-3 days before using it heavily (warm-up), and add real chats first.',
	'Do not blast the same text to many chats; vary it and spread sends over time.',
	'Keep replies human-paced: a short typing indicator and a pause between messages.',
	'Avoid mass joining groups or mass adding members in one go.',
	'Do not run the same session in two places at once.'
]

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

/**
 * Anti-ban helper: sends through ONE queue per socket with a minimum gap plus random jitter, a short typing
 * indicator and a per-chat limit. Use it for bulk or automatic sends; normal replies can keep using sendMessage.
 */
export const makeHumanizer = (sock: AnySock) => {
	let chain: Promise<unknown> = Promise.resolve()
	let lastSendAt = 0
	const perChat = new Map<string, number[]>()

	const humanSend = (jid: string, content: any, opts: HumanSendOptions = {}) => {
		const run = async () => {
			const minGap = opts.minGapMs ?? 1200
			const jitter = opts.jitterMs ?? 800
			const limit = opts.perChatPerMinute ?? 20

			// per-chat sliding window
			const now = Date.now()
			const stamps = (perChat.get(jid) || []).filter(t => now - t < 60_000)
			if (stamps.length >= limit) await sleep(60_000 - (now - stamps[0]!) + Math.random() * jitter)

			const gap = Date.now() - lastSendAt
			const wait = Math.max(0, minGap - gap) + Math.random() * jitter
			if (wait > 0) await sleep(wait)

			if (opts.typing !== false && (content?.text || content?.caption)) {
				const len = String(content.text || content.caption).length

				try {
					await sock.sendPresenceUpdate('composing', jid)
					await sleep(Math.min(4000, 400 + len * 25) * (0.7 + Math.random() * 0.6))
					await sock.sendPresenceUpdate('paused', jid)
				} catch {}
			}

			const res = await sock.sendMessage(jid, content, opts.sendOptions)
			lastSendAt = Date.now()
			const list = (perChat.get(jid) || []).filter(t => lastSendAt - t < 60_000)
			list.push(lastSendAt)
			perChat.set(jid, list)
			return res
		}

		const p = chain.then(run, run)
		chain = p.catch(() => {})
		return p
	}

	return { humanSend }
}
