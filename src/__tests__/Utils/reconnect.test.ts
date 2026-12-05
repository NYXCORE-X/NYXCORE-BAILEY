import { describe, expect, it } from '@jest/globals'
import { parseWaVersion } from '../../Utils/generics'
import { getReconnectPlan } from '../../Utils/reconnect'

describe('getReconnectPlan', () => {
	it('does not reconnect after logout, ban or replacement', () => {
		expect(getReconnectPlan(401).reconnect).toBe(false)
		expect(getReconnectPlan(401).clearSession).toBe(true)
		expect(getReconnectPlan(403).reconnect).toBe(false)
		expect(getReconnectPlan(440).reconnect).toBe(false)
	})

	it('backs off on 408 and caps the wait', () => {
		expect(getReconnectPlan(408, 1).waitMs).toBe(5000)
		expect(getReconnectPlan(408, 3).waitMs).toBe(20_000)
		expect(getReconnectPlan(408, 20).waitMs).toBe(60_000)
	})

	it('reconnects at once after 515 and quickly after 428', () => {
		expect(getReconnectPlan(515)).toMatchObject({ reconnect: true, waitMs: 0, clearSession: false })
		expect(getReconnectPlan(428, 1).waitMs).toBe(1000)
	})

	it('clears a bad session only on the third 500 in a row', () => {
		expect(getReconnectPlan(500, 1).clearSession).toBe(false)
		expect(getReconnectPlan(500, 2).clearSession).toBe(false)
		expect(getReconnectPlan(500, 3).clearSession).toBe(true)
	})

	it('waits longer each time WhatsApp is unavailable (503)', () => {
		expect(getReconnectPlan(503, 2).waitMs).toBe(60_000)
		expect(getReconnectPlan(503, 50).waitMs).toBe(300_000)
	})

	it('has a sane default for unknown codes', () => {
		expect(getReconnectPlan(undefined)).toMatchObject({ reconnect: true, clearSession: false })
	})
})

describe('parseWaVersion', () => {
	it('finds the version wherever it is in the file', () => {
		const ts = 'import x\n\nconst version = [2, 3000, 1056491763]\nBuffer.from([6, 0])'
		expect(parseWaVersion(ts)).toEqual([2, 3000, 1056491763])
		expect(parseWaVersion('{ "version": [2, 3000, 77] }')).toEqual([2, 3000, 77])
		expect(parseWaVersion('nothing here')).toBeUndefined()
	})
})
