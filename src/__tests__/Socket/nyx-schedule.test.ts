import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
	makeSchedule,
	parseDelay,
	resolveScheduleTime,
	SCHEDULE_MAX_AHEAD_MS,
	type ScheduledMessage,
	type ScheduleStore
} from '../../Socket/nyx/schedule'

/* eslint-disable @typescript-eslint/no-explicit-any */

const makeSock = () =>
	({ sendMessage: jest.fn(async (_jid: string, _c: any, _o?: any) => ({ key: { id: 'X' } })) }) as any

beforeEach(() => {
	jest.useFakeTimers()
})
afterEach(() => {
	jest.useRealTimers()
})

describe('parseDelay / resolveScheduleTime', () => {
	it('reads durations', () => {
		expect(parseDelay('10m')).toBe(600_000)
		expect(parseDelay('1d12h')).toBe(129_600_000)
		expect(parseDelay('30 s')).toBe(30_000)
		expect(parseDelay('hello')).toBeNull()
		expect(parseDelay('')).toBeNull()
	})

	it('accepts Date, ms, delay and date strings', () => {
		expect(resolveScheduleTime(new Date(5000))).toBe(5000)
		expect(resolveScheduleTime(7000)).toBe(7000)
		expect(resolveScheduleTime('2m', 1000)).toBe(121_000)
		expect(resolveScheduleTime('2026-12-25T08:00:00Z')).toBe(Date.parse('2026-12-25T08:00:00Z'))
		expect(() => resolveScheduleTime('nonsense')).toThrow()
	})
})

describe('scheduleMessage', () => {
	it('sends at the right time to a dm, a group and a channel', async () => {
		const sock = makeSock()
		const s = makeSchedule(sock)
		await s.scheduleMessage('1@s.whatsapp.net', { text: 'dm' }, '1m')
		await s.scheduleMessage('2@g.us', { text: 'group' }, '2m')
		await s.scheduleMessage('3@newsletter', { text: 'channel' }, '3m')
		expect(s.listScheduled()).toHaveLength(3)
		await jest.advanceTimersByTimeAsync(59_000)
		expect(sock.sendMessage).not.toHaveBeenCalled()
		await jest.advanceTimersByTimeAsync(2_000)
		expect(sock.sendMessage).toHaveBeenCalledTimes(1)
		expect(sock.sendMessage.mock.calls[0][0]).toBe('1@s.whatsapp.net')
		await jest.advanceTimersByTimeAsync(120_000)
		expect(sock.sendMessage.mock.calls.map((c: any) => c[0])).toEqual(['1@s.whatsapp.net', '2@g.us', '3@newsletter'])
		expect(s.listScheduled()).toHaveLength(0)
	})

	it('rejects too soon, too far and bad input', async () => {
		const s = makeSchedule(makeSock())
		await expect(s.scheduleMessage('1@s.whatsapp.net', { text: 'x' }, 0)).rejects.toThrow('too soon')
		await expect(s.scheduleMessage('1@s.whatsapp.net', { text: 'x' }, '15d')).rejects.toThrow('too far')
		await expect(
			s.scheduleMessage('1@s.whatsapp.net', { text: 'x' }, '15d', { maxAheadMs: 20 * 86_400_000 })
		).resolves.toBeTruthy()
		await expect(s.scheduleMessage('nope', { text: 'x' }, '1m')).rejects.toThrow('chat id')
		await expect(s.scheduleMessage('1@s.whatsapp.net', null, '1m')).rejects.toThrow('content')
		expect(SCHEDULE_MAX_AHEAD_MS).toBe(14 * 86_400_000)
	})

	it('cancels, lists by chat, and cancels all', async () => {
		const sock = makeSock()
		const s = makeSchedule(sock)
		const a = await s.scheduleMessage('1@s.whatsapp.net', { text: 'a' }, '1m')
		await s.scheduleMessage('2@g.us', { text: 'b' }, '1m')
		await s.scheduleMessage('2@g.us', { text: 'c' }, '2m')
		expect(s.listScheduled('2@g.us')).toHaveLength(2)
		expect(await s.cancelScheduled(a.id)).toBe(true)
		expect(await s.cancelScheduled(a.id)).toBe(false)
		expect(await s.cancelAllScheduled('2@g.us')).toBe(2)
		await jest.advanceTimersByTimeAsync(600_000)
		expect(sock.sendMessage).not.toHaveBeenCalled()
	})

	it('drops quoted from sendOptions and passes the rest', async () => {
		const sock = makeSock()
		const s = makeSchedule(sock)
		const item = await s.scheduleMessage('1@s.whatsapp.net', { text: 'a' }, '1m', {
			sendOptions: { quoted: { x: 1 }, ephemeralExpiration: 60 }
		})
		expect(item.sendOptions).toEqual({ ephemeralExpiration: 60 })
		await jest.advanceTimersByTimeAsync(61_000)
		expect(sock.sendMessage.mock.calls[0][2]).toEqual({ ephemeralExpiration: 60 })
	})

	it('retries a failed send and reports onSent / onError', async () => {
		const sock = makeSock()
		sock.sendMessage.mockRejectedValueOnce(new Error('offline'))
		const onSent = jest.fn()
		const s = makeSchedule(sock)
		await s.scheduleMessage('1@s.whatsapp.net', { text: 'a' }, '1m', { onSent, retryDelayMs: 1000 })
		await jest.advanceTimersByTimeAsync(63_000)
		expect(sock.sendMessage).toHaveBeenCalledTimes(2)
		expect(onSent).toHaveBeenCalledTimes(1)

		const bad = makeSock()
		bad.sendMessage.mockRejectedValue(new Error('down'))
		const onError = jest.fn()
		const s2 = makeSchedule(bad)
		await s2.scheduleMessage('1@s.whatsapp.net', { text: 'a' }, '1m', { onError, retries: 1, retryDelayMs: 1000 })
		await jest.advanceTimersByTimeAsync(63_000)
		expect(bad.sendMessage).toHaveBeenCalledTimes(2)
		expect(onError).toHaveBeenCalledTimes(1)
		expect(s2.listScheduled()).toHaveLength(0)
	})
})

describe('store', () => {
	const memStore = (initial: ScheduledMessage[] = []) => {
		const state = { list: initial, saves: 0 }
		const store: ScheduleStore = {
			load: () => state.list,
			save: l => {
				state.list = JSON.parse(JSON.stringify(l))
				state.saves++
			}
		}
		return { state, store }
	}

	it('saves changes and reloads waiting messages after a restart', async () => {
		const { state, store } = memStore()
		const a = makeSchedule(makeSock())
		await a.setScheduleStore(store)
		await a.scheduleMessage('1@s.whatsapp.net', { text: 'a' }, '5m')
		expect(state.list).toHaveLength(1)

		const sock2 = makeSock()
		const b = makeSchedule(sock2)
		expect(await b.setScheduleStore(store)).toBe(1)
		await jest.advanceTimersByTimeAsync(301_000)
		expect(sock2.sendMessage).toHaveBeenCalledTimes(1)
		expect(state.list).toHaveLength(0)
	})

	it('sends missed messages by default and drops them with missed: drop', async () => {
		const old: ScheduledMessage = {
			id: 'sch_old',
			jid: '1@s.whatsapp.net',
			content: { text: 'late' },
			sendAt: Date.now() - 1000,
			createdAt: 0
		}
		const sock = makeSock()
		const s = makeSchedule(sock)
		await s.setScheduleStore(memStore([old]).store)
		await jest.advanceTimersByTimeAsync(10)
		expect(sock.sendMessage).toHaveBeenCalledTimes(1)

		const sock2 = makeSock()
		const s2 = makeSchedule(sock2)
		expect(await s2.setScheduleStore(memStore([old]).store, { missed: 'drop' })).toBe(0)
		await jest.advanceTimersByTimeAsync(10)
		expect(sock2.sendMessage).not.toHaveBeenCalled()
	})
})
