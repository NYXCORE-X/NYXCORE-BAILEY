/**
 * Polls: count votes as they arrive and vote in a poll from this account.
 * Vote counting uses the socket's own `poll.vote` event, so nothing in the core changes.
 */
import { proto } from '../../../WAProto/index.js'
import { sha256 } from '../../Utils/crypto'
import { generateMessageIDV2 } from '../../Utils/generics'
import { generateWAMessageFromContent } from '../../Utils/messages'
import { encryptPollVote } from '../../Utils/process-message'
import { isLidUser, jidNormalizedUser } from '../../WABinary'
import type { AnySock } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface PollTally {
	pollId: string
	chat: string
	/** option name -> voter ids, latest vote of each voter only */
	options: Record<string, string[]>
	totalVoters: number
	updatedAt: number
}

const trackers = new WeakMap<
	object,
	Map<string, { chat: string; votes: Map<string, { options: string[]; t: number }> }>
>()

export const makePolls = (sock: AnySock) => {
	let polls = trackers.get(sock)
	if (!polls) {
		polls = new Map()
		trackers.set(sock, polls)
		sock.ev?.on?.('poll.vote', (list: any[]) => {
			for (const v of list || []) {
				const id = v?.pollKey?.id
				if (!id) continue
				let p = polls!.get(id)
				if (!p) {
					p = { chat: v.pollKey.remoteJid || '', votes: new Map() }
					polls!.set(id, p)
					if (polls!.size > 300) polls!.delete(polls!.keys().next().value as string) // keep memory bounded
				}

				p.votes.set(String(v.voter), { options: v.options || [], t: v.timestamp || Date.now() })
			}
		})
	}

	/** current results of a poll, or null when no vote was seen (votes before the bot started are not known) */
	const pollResults = (pollId: string): PollTally | null => {
		const p = polls!.get(pollId)
		if (!p) return null
		const options: Record<string, string[]> = {}
		let total = 0
		let updatedAt = 0
		for (const [voter, v] of p.votes) {
			updatedAt = Math.max(updatedAt, v.t)
			if (!v.options.length) continue // a removed vote
			total++
			for (const o of v.options) (options[o] ||= []).push(voter)
		}

		return { pollId, chat: p.chat, options, totalVoters: total, updatedAt }
	}

	/**
	 * Vote in a poll. pollMessage = the stored poll message { key, message } (it must carry its messageSecret).
	 * optionNames = one or more of the poll's options. An empty list removes your vote.
	 */
	const votePoll = async (
		pollMessage: { key: any; message?: any },
		optionNames: string[],
		opts: { creatorJid?: string; voterJid?: string } = {}
	) => {
		const msg = pollMessage?.message
		const inner =
			msg?.pollCreationMessage ||
			msg?.pollCreationMessageV2 ||
			msg?.pollCreationMessageV3 ||
			msg?.ephemeralMessage?.message?.pollCreationMessageV3 ||
			msg?.ephemeralMessage?.message?.pollCreationMessageV2
		if (!inner) throw new Error('That message is not a poll.')
		const secret =
			msg.messageContextInfo?.messageSecret || msg.ephemeralMessage?.message?.messageContextInfo?.messageSecret
		if (!secret) throw new Error('The poll secret is not available, so this poll cannot be voted on from here.')
		const known: string[] = (inner.options || []).map((o: any) => String(o.optionName || ''))
		const wanted: string[] = []
		for (const n of optionNames) {
			const hit = known.find(k => k.toLowerCase() === String(n).trim().toLowerCase())
			if (!hit) throw new Error(`"${n}" is not one of the options: ${known.join(', ')}`)
			wanted.push(hit)
		}

		if (wanted.length > 1 && inner.selectableOptionsCount === 1) throw new Error('This poll allows only one choice.')
		const key = pollMessage.key
		const me = sock.authState.creds.me
		const creatorRaw = opts.creatorJid || (key.fromMe ? me.id : key.participant || key.remoteJid)
		const creatorJid = jidNormalizedUser(creatorRaw)
		const voterJid = opts.voterJid || jidNormalizedUser(isLidUser(creatorJid) && me.lid ? me.lid : me.id)
		const vote = encryptPollVote(
			wanted.map(n => new Uint8Array(sha256(Buffer.from(n)))),
			{ pollCreatorJid: creatorJid, pollMsgId: key.id, pollEncKey: secret, voterJid }
		)
		const chat = key.remoteJid
		const full = generateWAMessageFromContent(
			chat,
			proto.Message.create({
				pollUpdateMessage: {
					pollCreationMessageKey: key,
					vote,
					senderTimestampMs: Date.now() as any
				}
			}),
			{ userJid: me.id, messageId: generateMessageIDV2(me.id) }
		)
		await sock.relayMessage(chat, full.message!, { messageId: full.key.id! })
		return { voted: wanted, messageId: full.key.id }
	}

	return { pollResults, votePoll }
}
