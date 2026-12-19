import { MessageRetryManager } from '../../Utils/message-retry-manager'

const logger = {
	trace() {},
	debug() {},
	info() {},
	warn() {},
	error() {},
	child() {
		return logger
	}
} as any

describe('MessageRetryManager retry limit', () => {
	it('stops at maxMsgRetryCount with one atomic check-and-increment', () => {
		const m = new MessageRetryManager(logger, 3)
		expect(m.tryIncrement('A')).toEqual({ proceed: true, count: 1 })
		expect(m.tryIncrement('A')).toEqual({ proceed: true, count: 2 })
		expect(m.tryIncrement('A')).toEqual({ proceed: true, count: 3 })
		expect(m.tryIncrement('A')).toEqual({ proceed: false, count: 3 })
	})

	it('keeps an exhausted counter, so another delivery of the same message does not start over', () => {
		const m = new MessageRetryManager(logger, 2)
		m.tryIncrement('B')
		m.tryIncrement('B')
		expect(m.tryIncrement('B').proceed).toBe(false)
		m.markRetryFailed('B')
		expect(m.getRetryCount('B')).toBe(2)
		expect(m.tryIncrement('B').proceed).toBe(false)
	})

	it('restores a persisted count (e.g. after a reconnect) but never lowers the in-memory one', () => {
		const m = new MessageRetryManager(logger, 3)
		m.restoreRetryCount('C', 2)
		expect(m.getRetryCount('C')).toBe(2)
		m.restoreRetryCount('C', 1)
		expect(m.getRetryCount('C')).toBe(2)
		expect(m.tryIncrement('C')).toEqual({ proceed: true, count: 3 })
		expect(m.tryIncrement('C').proceed).toBe(false)
	})

	it('a cache that already holds the limit stops the retry', () => {
		const m = new MessageRetryManager(logger, 5)
		m.restoreRetryCount('D', 5)
		expect(m.tryIncrement('D').proceed).toBe(false)
	})
})
