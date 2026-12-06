import type { AnySock } from './shared'

export interface DeafWatchOptions {
	/** no incoming chat message for this long (ms) counts as "quiet". Default 20 minutes */
	quietMs?: number
	/** how often to check, ms. Default 60 seconds */
	checkEveryMs?: number
	/** called once when the socket looks deaf; the watch re-arms after the next incoming message */
	onDeaf?: (info: { quietForMs: number; lastInboundAt: number }) => void
}

/**
 * "Deaf session" watchdog: the socket is connected and answers pings, but WhatsApp has stopped delivering
 * incoming messages (a known failure after long uptime or a session conflict).
 *
 * It is a HEURISTIC for busy accounts: it only fires after at least one incoming message was seen on this
 * connection and then nothing arrived for `quietMs`. It never reconnects by itself, it only calls `onDeaf`
 * (and emits 'nyx.deaf') so your app decides what to do (usually: restart the socket).
 */
export const makeHealth = (sock: AnySock) => {
	const startDeafWatch = (opts: DeafWatchOptions = {}) => {
		const quietMs = opts.quietMs ?? 20 * 60_000
		let lastInboundAt = 0
		let fired = false

		const onUpsert = (u: { messages?: { key?: { fromMe?: boolean } }[] }) => {
			for (const m of u?.messages || []) {
				if (m?.key && !m.key.fromMe) {
					lastInboundAt = Date.now()
					fired = false
				}
			}
		}

		sock.ev.on('messages.upsert', onUpsert)
		const timer = setInterval(() => {
			if (fired || !lastInboundAt) return
			const quietFor = Date.now() - lastInboundAt
			if (quietFor >= quietMs) {
				fired = true
				const info = { quietForMs: quietFor, lastInboundAt }

				try {
					opts.onDeaf?.(info)
				} catch {}

				try {
					sock.ev.emit('nyx.deaf', info)
				} catch {}
			}
		}, opts.checkEveryMs ?? 60_000)

		;(timer as any)?.unref?.()

		return () => {
			clearInterval(timer)

			try {
				sock.ev.off('messages.upsert', onUpsert)
			} catch {}
		}
	}

	return { startDeafWatch }
}
