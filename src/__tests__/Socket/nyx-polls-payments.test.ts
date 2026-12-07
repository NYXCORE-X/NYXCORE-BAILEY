import { describe, expect, it, jest } from '@jest/globals'
import { EventEmitter } from 'events'
import { makeGroupStatus } from '../../Socket/nyx/groupStatus'
import { makePayments } from '../../Socket/nyx/payments'
import { makePolls } from '../../Socket/nyx/polls'
import { sha256 } from '../../Utils/crypto'
import { decryptPollVote, encryptPollVote } from '../../Utils/process-message'

const ctx = {
	pollCreatorJid: '111@s.whatsapp.net',
	pollMsgId: 'POLL1',
	pollEncKey: new Uint8Array(32).fill(7),
	voterJid: '222@s.whatsapp.net'
}

describe('poll vote encryption', () => {
	it('round-trips through the existing decrypt', () => {
		const hash = new Uint8Array(sha256(Buffer.from('Yes')))
		const enc = encryptPollVote([hash], ctx)
		const dec = decryptPollVote(enc, ctx)
		expect(Buffer.from(dec.selectedOptions![0]!).equals(Buffer.from(hash))).toBe(true)
	})

	it('fails to decrypt for a different voter', () => {
		const enc = encryptPollVote([new Uint8Array(sha256(Buffer.from('Yes')))], ctx)
		expect(() => decryptPollVote(enc, { ...ctx, voterJid: '333@s.whatsapp.net' })).toThrow()
	})
})

const makePollSock = () => {
	const ev = new EventEmitter()
	const relayed: any[] = []
	const sock: any = {
		ev: { on: ev.on.bind(ev), emit: ev.emit.bind(ev) },
		authState: { creds: { me: { id: '222:5@s.whatsapp.net', lid: '999@lid' } } },
		relayMessage: jest.fn(async (...a: any[]) => relayed.push(a))
	}
	return { sock, ev, relayed }
}

describe('poll tally', () => {
	it('keeps only the latest vote of each voter and drops removed votes', () => {
		const { sock, ev } = makePollSock()
		const polls = makePolls(sock)
		const key = { id: 'P', remoteJid: 'g@g.us' }
		ev.emit('poll.vote', [{ pollKey: key, voter: 'a', options: ['Yes'], timestamp: 1 }])
		ev.emit('poll.vote', [{ pollKey: key, voter: 'b', options: ['No'], timestamp: 2 }])
		ev.emit('poll.vote', [{ pollKey: key, voter: 'a', options: ['No'], timestamp: 3 }])
		ev.emit('poll.vote', [{ pollKey: key, voter: 'b', options: [], timestamp: 4 }])
		const r = polls.pollResults('P')!
		expect(r.options).toEqual({ No: ['a'] })
		expect(r.totalVoters).toBe(1)
		expect(polls.pollResults('missing')).toBeNull()
	})

	it('does not attach twice to the same socket', () => {
		const { sock, ev } = makePollSock()
		makePolls(sock)
		makePolls(sock)
		expect(ev.listenerCount('poll.vote')).toBe(1)
	})
})

describe('voting', () => {
	const poll = {
		key: { id: 'POLL1', remoteJid: 'g@g.us', participant: '111@s.whatsapp.net', fromMe: false },
		message: {
			messageContextInfo: { messageSecret: new Uint8Array(32).fill(7) },
			pollCreationMessageV3: {
				name: 'Q',
				options: [{ optionName: 'Yes' }, { optionName: 'No' }],
				selectableOptionsCount: 1
			}
		}
	}

	it('sends an encrypted vote that the decrypt side can read', async () => {
		const { sock, relayed } = makePollSock()
		const polls = makePolls(sock)
		await polls.votePoll(poll, ['yes'])
		const sent = relayed[0][1].pollUpdateMessage
		const dec = decryptPollVote(sent.vote, ctx)
		expect(Buffer.from(dec.selectedOptions![0]!).equals(Buffer.from(sha256(Buffer.from('Yes'))))).toBe(true)
	})

	it('rejects unknown options and several choices on a single-choice poll', async () => {
		const { sock } = makePollSock()
		const polls = makePolls(sock)
		await expect(polls.votePoll(poll, ['Maybe'])).rejects.toThrow(/not one of the options/)
		await expect(polls.votePoll(poll, ['Yes', 'No'])).rejects.toThrow(/only one choice/)
		await expect(polls.votePoll({ key: poll.key, message: { conversation: 'hi' } }, ['Yes'])).rejects.toThrow(
			/not a poll/
		)
	})
})

describe('payment request', () => {
	it('builds the request and validates input', async () => {
		const { sock, relayed } = makePollSock()
		const pay = makePayments(sock)
		await pay.requestPayment('333@s.whatsapp.net', { amount: 5000, currency: 'ngn', note: 'lunch' })
		const m = relayed[0][1].requestPaymentMessage
		expect(m.currencyCodeIso4217).toBe('NGN')
		expect(Number(m.amount1000)).toBe(5000000)
		expect(m.requestFrom).toBe('333@s.whatsapp.net')
		await expect(pay.requestPayment('333@s.whatsapp.net', { amount: 0, currency: 'NGN' })).rejects.toThrow(/above zero/)
		await expect(pay.requestPayment('333@s.whatsapp.net', { amount: 5, currency: 'NAIRA' })).rejects.toThrow(/3 letter/)
		await expect(pay.requestPayment('g@g.us', { amount: 5, currency: 'NGN' })).rejects.toThrow(/who should pay/)
	})
})

describe('group status helpers', () => {
	it('recognises a group status and deletes one', async () => {
		const sendMessage = jest.fn<(...a: any[]) => Promise<unknown>>(async () => ({}))
		const gs = makeGroupStatus({ sendMessage } as any)
		const msg = {
			key: { remoteJid: 'g@g.us', participant: 'a@s.whatsapp.net', id: 'S1' },
			message: { groupStatusMessageV2: {} }
		}
		expect(gs.groupStatusInfo(msg)).toMatchObject({ groupJid: 'g@g.us', sender: 'a@s.whatsapp.net' })
		expect(gs.groupStatusInfo({ key: msg.key, message: { conversation: 'x' } })).toBeNull()
		await gs.deleteGroupStatus('g@g.us', { id: 'S1' })
		expect(sendMessage).toHaveBeenCalledWith('g@g.us', { delete: expect.objectContaining({ id: 'S1', fromMe: true }) })
	})
})
