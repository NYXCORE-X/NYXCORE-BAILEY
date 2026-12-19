/**
 * Fun helpers for bots: a live ticker, self-deleting messages, a quiz game played with polls and a slideshow sticker.
 * They only call methods that already exist on the socket (sendMessage, ev, sendSoundSticker).
 */
import { makeSlideshowSticker, type SlideshowStickerOptions } from '../../Utils/media-helpers'
import { type AnySock, sleep } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface LiveTickerOptions {
	/** time between updates in ms (default 5000, at least 2000 so WhatsApp does not rate-limit the edits) */
	intervalMs?: number
	/** how many updates to make at most (default 20, max 60) */
	rounds?: number
	/** text the message ends with when it stops (default: the last update stays) */
	finalText?: string
	quoted?: any
}

export interface TimedMessageResult {
	message: any
	/** keep the message after all */
	cancel: () => void
	/** delete it now instead of waiting */
	deleteNow: () => Promise<void>
}

export interface PollGameQuestion {
	question: string
	options: string[]
	/** the right answer: its position (0 is the first) or its text */
	answer: number | string
	/** how long people have to vote, in seconds (default: the game's `seconds`) */
	seconds?: number
}

export interface PollGameOptions {
	/** default time per question in seconds (default 20, 5 to 120) */
	seconds?: number
	/** pause between the answer and the next question in ms (default 3000) */
	pauseMs?: number
	quoted?: any
	/** called after every question with the running scores */
	onScore?: (scores: Record<string, number>, index: number) => void
}

export interface PollGameResult {
	scores: Record<string, number>
	/** best player first */
	ranking: Array<{ jid: string; points: number }>
}

const MEDALS = ['🥇', '🥈', '🥉']
/** a pending timer must not keep the process alive */
const unrefTimer = <T>(timer: T): T => {
	;(timer as any)?.unref?.()
	return timer
}

const tag = (jid: string) => `@${String(jid).split('@')[0]!.split(':')[0]}`

/** Points for a right answer: 1000 at once, falling to 100 when the time is nearly up. */
export const pollPoints = (elapsedMs: number, totalMs: number) =>
	Math.round(1000 - 900 * Math.min(1, Math.max(0, elapsedMs / Math.max(1, totalMs))))

export const makeFun = (sock: AnySock) => {
	/** A message that updates itself (prices, scores, a countdown). `getText` is called again for every update. */
	const sendLiveTicker = async (jid: string, getText: () => string | Promise<string>, opts: LiveTickerOptions = {}) => {
		const intervalMs = Math.max(2000, opts.intervalMs ?? 5000)
		const rounds = Math.min(60, Math.max(1, Math.floor(opts.rounds ?? 20)))
		const message = await sock.sendMessage(jid, { text: await getText() }, opts.quoted ? { quoted: opts.quoted } : {})
		let last = ''
		let stopped = false
		let wake: (() => void) | undefined
		const stop = async () => {
			stopped = true
			wake?.()
			await done
		}

		const done = (async () => {
			let failures = 0
			for (let i = 0; i < rounds && !stopped; i++) {
				await new Promise<void>(resolve => {
					wake = resolve
					unrefTimer(setTimeout(resolve, intervalMs))
				})
				if (stopped) break
				try {
					const text = await getText()
					failures = 0
					if (text && text !== last) {
						last = text
						await sock.sendMessage(jid, { text, edit: message.key })
					}
				} catch {
					// 3 failed updates in a row mean the source or the chat is gone
					if (++failures >= 3) break
				}
			}

			if (opts.finalText) {
				try {
					await sock.sendMessage(jid, { text: opts.finalText, edit: message.key })
				} catch {
					// the message may be deleted already
				}
			}
		})()
		return { message, stop, done }
	}

	/** Send a message and delete it for everyone after `seconds` (1 to 86400). Timers are lost when the bot restarts. */
	const sendTimedMessage = async (
		jid: string,
		content: any,
		seconds: number,
		opts: { quoted?: any } = {}
	): Promise<TimedMessageResult> => {
		const s = Number(seconds)
		if (!Number.isFinite(s) || s < 1 || s > 86400) throw new Error('Seconds must be between 1 and 86400.')
		const message = await sock.sendMessage(jid, content, opts.quoted ? { quoted: opts.quoted } : {})
		let timer: ReturnType<typeof setTimeout> | undefined
		const deleteNow = async () => {
			if (timer) clearTimeout(timer)
			timer = undefined
			await sock.sendMessage(jid, { delete: message.key })
		}

		timer = unrefTimer(
			setTimeout(() => {
				timer = undefined
				sock.sendMessage(jid, { delete: message.key }).catch(() => undefined)
			}, s * 1000)
		)
		const cancel = () => {
			if (timer) clearTimeout(timer)
			timer = undefined
		}

		return { message, cancel, deleteNow }
	}

	/** A quiz played with polls: one poll per question, faster right answers earn more, a leaderboard at the end. */
	const sendPollGame = async (
		jid: string,
		questions: PollGameQuestion[],
		opts: PollGameOptions = {}
	): Promise<PollGameResult> => {
		if (!Array.isArray(questions) || questions.length < 1 || questions.length > 20) {
			throw new Error('A poll game needs 1 to 20 questions.')
		}

		for (const q of questions) {
			if (!q?.question || !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 12) {
				throw new Error('Every question needs a text and 2 to 12 options.')
			}

			const index = typeof q.answer === 'number' ? q.answer : q.options.indexOf(q.answer)
			if (!Number.isInteger(index) || index < 0 || index >= q.options.length) {
				throw new Error(`The answer of "${q.question}" is not one of its options.`)
			}
		}

		const scores: Record<string, number> = {}
		const quoted = opts.quoted ? { quoted: opts.quoted } : {}
		for (let n = 0; n < questions.length; n++) {
			const q = questions[n]!
			const correct = q.options[typeof q.answer === 'number' ? q.answer : q.options.indexOf(q.answer)]!
			const totalMs = Math.min(120, Math.max(5, q.seconds ?? opts.seconds ?? 20)) * 1000
			const poll = await sock.sendMessage(
				jid,
				{ poll: { name: `❓ ${n + 1}/${questions.length}  ${q.question}`, values: q.options, selectableCount: 1 } },
				quoted
			)
			sock.secretStore?.remember?.(poll)
			const startedAt = Date.now()
			// the latest vote of each person counts, with the time it arrived
			const votes = new Map<string, { picks: string[]; at: number }>()
			const handler = (list: any[]) => {
				for (const v of list || []) {
					if (v?.pollKey?.id === poll.key.id) votes.set(String(v.voter), { picks: v.options || [], at: Date.now() })
				}
			}

			sock.ev.on('poll.vote', handler)
			await sleep(totalMs)
			sock.ev.off('poll.vote', handler)

			const right = [...votes.entries()]
				.filter(([, v]) => v.picks.length === 1 && v.picks[0] === correct)
				.sort((a, b) => a[1].at - b[1].at)
			const lines: string[] = []
			for (const [voter, v] of right) {
				const pts = pollPoints(v.at - startedAt, totalMs)
				scores[voter] = (scores[voter] || 0) + pts
				lines.push(`${tag(voter)}  +${pts}`)
			}

			await sock.sendMessage(
				jid,
				{
					text: `✅ *${correct}*\n${lines.length ? lines.join('\n') : '_nobody got it_'}`,
					mentions: right.map(([voter]) => voter)
				},
				{}
			)
			opts.onScore?.({ ...scores }, n)
			if (n < questions.length - 1) await sleep(opts.pauseMs ?? 3000)
		}

		const ranking = Object.entries(scores)
			.map(([id, points]) => ({ jid: id, points }))
			.sort((a, b) => b.points - a.points)
		const board = ranking.length
			? ranking.map((r, i) => `${MEDALS[i] ?? `${i + 1}.`} ${tag(r.jid)}  *${r.points}*`).join('\n')
			: '_nobody scored_'
		await sock.sendMessage(jid, { text: `🏆 *LEADERBOARD*\n${board}`, mentions: ranking.map(r => r.jid) }, {})
		return { scores, ranking }
	}

	/** 2 to 8 pictures as ONE animated sticker that flips through them. Add `audio` to make it a sound sticker. */
	const sendSlideshowSticker = async (
		jid: string,
		images: Array<Buffer | Uint8Array | string>,
		opts: SlideshowStickerOptions & { audio?: any; audioMimetype?: string; quoted?: any } = {}
	) => {
		const { audio, audioMimetype, quoted, ...stickerOpts } = opts
		const sticker = await makeSlideshowSticker(images, stickerOpts)
		if (audio) {
			return sock.sendSoundSticker(jid, { sticker, audio, audioMimetype, isAnimated: true, quoted })
		}

		return sock.sendMessage(jid, { sticker }, quoted ? { quoted } : {})
	}

	return { sendLiveTicker, sendTimedMessage, sendPollGame, sendSlideshowSticker }
}
