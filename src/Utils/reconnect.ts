import { DisconnectReason } from '../Types'

export interface ReconnectPlan {
	/** should the app open a new socket at all? */
	reconnect: boolean
	/** how long to wait first, ms */
	waitMs: number
	/** the stored session is broken or revoked: delete it before reconnecting (or before asking for a new login) */
	clearSession: boolean
	reason: string
}

const cap = (n: number, max: number) => Math.min(n, max)

/**
 * Turns a close code (`lastDisconnect.error.output.statusCode`) into what an app should do next.
 * `attempt` is how many times in a row this same code has happened (1 = first time).
 *
 *   const plan = getReconnectPlan(code, attempt)
 *   if (plan.clearSession) wipeSession()
 *   if (plan.reconnect) setTimeout(start, plan.waitMs)
 */
export const getReconnectPlan = (code: number | undefined, attempt = 1): ReconnectPlan => {
	const n = Math.max(1, Math.floor(attempt))
	switch (code) {
		case DisconnectReason.loggedOut: // 401
			return { reconnect: false, waitMs: 0, clearSession: true, reason: 'Logged out: link the device again' }
		case DisconnectReason.forbidden: // 403
			return {
				reconnect: false,
				waitMs: 0,
				clearSession: false,
				reason: 'Forbidden: the account is restricted or banned'
			}
		case 419:
			return { reconnect: false, waitMs: 0, clearSession: true, reason: 'Session expired: link the device again' }
		case DisconnectReason.connectionReplaced: // 440
			return { reconnect: false, waitMs: 0, clearSession: false, reason: 'Replaced: open somewhere else' }
		case DisconnectReason.multideviceMismatch: // 411
			return { reconnect: false, waitMs: 0, clearSession: true, reason: 'Multi-device mismatch: link again' }
		case DisconnectReason.restartRequired: // 515, normal after pairing
			return { reconnect: true, waitMs: 0, clearSession: false, reason: 'Restart required (normal)' }
		case DisconnectReason.connectionClosed: // 428
			return { reconnect: true, waitMs: cap(1000 * n, 10_000), clearSession: false, reason: 'Connection closed' }
		case DisconnectReason.timedOut: // 408
			return {
				reconnect: true,
				waitMs: cap(5000 * 2 ** (n - 1), 60_000),
				clearSession: false,
				reason: 'Timed out: backing off'
			}
		case DisconnectReason.unavailableService: // 503
			return { reconnect: true, waitMs: cap(30_000 * n, 300_000), clearSession: false, reason: 'Unavailable' }
		case DisconnectReason.badSession: // 500
			return n >= 3
				? { reconnect: true, waitMs: 8000, clearSession: true, reason: 'Bad session 3 times in a row: clearing it' }
				: { reconnect: true, waitMs: 10_000, clearSession: false, reason: `Bad session (${n}/3)` }
		default:
			return {
				reconnect: true,
				waitMs: cap(3000 * n, 30_000),
				clearSession: false,
				reason: `Closed (${code ?? 'unknown'})`
			}
	}
}
