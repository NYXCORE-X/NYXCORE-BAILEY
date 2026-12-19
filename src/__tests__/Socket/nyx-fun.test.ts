import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { EventEmitter } from 'events'
import { makeCalls } from '../../Socket/nyx/calls'
import { makeFun, pollPoints } from '../../Socket/nyx/fun'

/* eslint-disable @typescript-eslint/no-explicit-any */

const makeSock = () => {
	const ev = new EventEmitter()
	let n = 0
	const sock: any = {
		ev,
		sent: [] as any[],
		sendMessage: jest.fn(async (jid: string, content: any) => {
			sock.sent.push(content)
			return { key: { id: `M${++n}`, remoteJid: jid, fromMe: true } }
		})
	}
	return sock
}

beforeEach(() => {
	jest.useFakeTimers()
})
afterEach(() => {
	jest.useRealTimers()
})

describe('pollPoints', () => {
	it('gives 1000 at once and 100 when the time is up', () => {
		expect(pollPoints(0, 20000)).toBe(1000)
		expect(pollPoints(20000, 20000)).toBe(100)
		expect(pollPoints(10000, 20000)).toBe(550)
		expect(pollPoints(99999, 20000)).toBe(100)
	})
})

describe('sendTimedMessage', () => {
	it('deletes the message after the time and can be cancelled', async () => {
		const sock = makeSock()
		const { sendTimedMessage } = makeFun(sock)
		const t = await sendTimedMessage('a@g.us', { text: 'secret' }, 10)
		await jest.advanceTimersByTimeAsync(9000)
		expect(sock.sendMessage).toHaveBeenCalledTimes(1)
		await jest.advanceTimersByTimeAsync(1500)
		expect(sock.sendMessage).toHaveBeenLastCalledWith('a@g.us', { delete: t.message.key })

		const keep = await sendTimedMessage('a@g.us', { text: 'keep' }, 5)
		keep.cancel()
		await jest.advanceTimersByTimeAsync(10000)
		expect(sock.sent.filter((c: any) => c.delete).length).toBe(1)
	})

	it('rejects bad times', async () => {
		const { sendTimedMessage } = makeFun(makeSock())
		await expect(sendTimedMessage('a@g.us', { text: 'x' }, 0)).rejects.toThrow('between 1 and 86400')
		await expect(sendTimedMessage('a@g.us', { text: 'x' }, 90000)).rejects.toThrow('between 1 and 86400')
	})
})

describe('sendLiveTicker', () => {
	it('edits the same message when the text changes and skips repeats', async () => {
		const sock = makeSock()
		const { sendLiveTicker } = makeFun(sock)
		const values = ['1', '2', '2', '3']
		let i = 0
		const t = await sendLiveTicker('a@g.us', () => `price ${values[Math.min(i++, values.length - 1)]}`, {
			intervalMs: 2000,
			rounds: 3,
			finalText: 'closed'
		})
		await jest.advanceTimersByTimeAsync(2000 * 4)
		await t.done
		const edits = sock.sent.filter((c: any) => c.edit).map((c: any) => c.text)
		expect(sock.sent[0].text).toBe('price 1')
		expect(edits).toEqual(['price 2', 'price 3', 'closed'])
	})

	it('can be stopped and gives up after 3 failed updates', async () => {
		const sock = makeSock()
		const { sendLiveTicker } = makeFun(sock)
		const t = await sendLiveTicker('a@g.us', () => 'x', { intervalMs: 2000, rounds: 50 })
		await t.stop()
		expect(sock.sent.length).toBe(1)

		let calls = 0
		const bad = await sendLiveTicker(
			'a@g.us',
			() => {
				if (calls++ === 0) return 'ok'
				throw new Error('down')
			},
			{ intervalMs: 2000, rounds: 50 }
		)
		await jest.advanceTimersByTimeAsync(2000 * 10)
		await bad.done
		expect(calls).toBe(4)
	})
})

describe('sendPollGame', () => {
	it('checks the questions', async () => {
		const { sendPollGame } = makeFun(makeSock())
		await expect(sendPollGame('a@g.us', [])).rejects.toThrow('1 to 20')
		await expect(sendPollGame('a@g.us', [{ question: 'q', options: ['a'], answer: 0 }])).rejects.toThrow('2 to 12')
		await expect(sendPollGame('a@g.us', [{ question: 'q', options: ['a', 'b'], answer: 'z' }])).rejects.toThrow(
			'not one of its options'
		)
	})

	it('scores right answers by speed and ranks the players', async () => {
		const sock = makeSock()
		const { sendPollGame } = makeFun(sock)
		const vote = (voter: string, option: string, pollId: string) =>
			sock.ev.emit('poll.vote', [{ pollKey: { id: pollId }, voter, options: [option] }])

		const game = sendPollGame(
			'a@g.us',
			[{ question: 'Capital of France?', options: ['Paris', 'Rome'], answer: 'Paris' }],
			{
				seconds: 20
			}
		)
		await jest.advanceTimersByTimeAsync(0)
		const pollId = 'M1'
		await jest.advanceTimersByTimeAsync(2000)
		vote('111@s.whatsapp.net', 'Paris', pollId)
		await jest.advanceTimersByTimeAsync(8000)
		vote('222@s.whatsapp.net', 'Paris', pollId)
		vote('333@s.whatsapp.net', 'Rome', pollId)
		await jest.advanceTimersByTimeAsync(20000)
		const result = await game

		expect(result.ranking.map(r => r.jid)).toEqual(['111@s.whatsapp.net', '222@s.whatsapp.net'])
		expect(result.scores['111@s.whatsapp.net']).toBeGreaterThan(result.scores['222@s.whatsapp.net']!)
		expect(result.scores['333@s.whatsapp.net']).toBeUndefined()
		const texts = sock.sent.map((c: any) => c.text).filter(Boolean)
		expect(texts[0]).toContain('✅ *Paris*')
		expect(texts[1]).toContain('🏆 *LEADERBOARD*')
		expect(texts[1]).toContain('🥇 @111')
	})
})

describe('getCallManager', () => {
	it('explains how to install the calls package when it is missing', async () => {
		const { getCallManager } = makeCalls(makeSock())
		await expect(getCallManager()).rejects.toThrow('npm i baileys-voip')
	})
})
