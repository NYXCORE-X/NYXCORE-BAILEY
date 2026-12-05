import { EventEmitter } from 'events'
import { describe, expect, it, jest } from '@jest/globals'
import { makeHealth } from '../../Socket/nyx/health'
import { makeHumanizer } from '../../Socket/nyx/humanize'

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('deaf watch', () => {
	it('fires once when incoming messages stop, and re-arms after the next one', async () => {
		const ev = new EventEmitter()
		const sock: any = { ev: { on: ev.on.bind(ev), off: ev.off.bind(ev), emit: ev.emit.bind(ev) } }
		const onDeaf = jest.fn()
		const stop = makeHealth(sock).startDeafWatch({ quietMs: 60, checkEveryMs: 20, onDeaf })

		await sleep(100)
		expect(onDeaf).not.toHaveBeenCalled() // nothing ever arrived: not "deaf", just a quiet account

		ev.emit('messages.upsert', { messages: [{ key: { fromMe: false } }] })
		ev.emit('messages.upsert', { messages: [{ key: { fromMe: true } }] }) // our own sends do not count
		await sleep(150)
		expect(onDeaf).toHaveBeenCalledTimes(1)

		ev.emit('messages.upsert', { messages: [{ key: { fromMe: false } }] })
		await sleep(150)
		expect(onDeaf).toHaveBeenCalledTimes(2)
		stop()
	})
})

describe('humanSend', () => {
	it('keeps order, adds the minimum gap and a typing indicator', async () => {
		const events: string[] = []
		const sock: any = {
			sendPresenceUpdate: jest.fn(async (p: string) => void events.push(p)),
			sendMessage: jest.fn(async (_jid: string, c: any) => void events.push(`send:${c.text}`))
		}
		const { humanSend } = makeHumanizer(sock)
		const t0 = Date.now()
		await Promise.all([
			humanSend('1@s.whatsapp.net', { text: 'a' }, { minGapMs: 120, jitterMs: 0 }),
			humanSend('1@s.whatsapp.net', { text: 'b' }, { minGapMs: 120, jitterMs: 0, typing: false })
		])
		expect(events.filter(e => e.startsWith('send'))).toEqual(['send:a', 'send:b'])
		expect(events).toContain('composing')
		expect(Date.now() - t0).toBeGreaterThanOrEqual(110)
	})
})
