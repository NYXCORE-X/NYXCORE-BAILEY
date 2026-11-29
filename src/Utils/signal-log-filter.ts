/**
 * libsignal prints one console line per message it cannot decrypt ("Failed to decrypt message with
 * any known session...", "Session error:...", "Bad MAC"). When a session was paired and then sat idle
 * for a long time, hundreds of queued old messages arrive at once and flood the console.
 *
 * This installs a small console filter that swallows those lines and prints ONE summary line
 * after the burst ends. Everything else on the console is untouched.
 */
const NOISE = [
	/Failed to decrypt message with any known session/i,
	/^Session error:/i,
	/Bad MAC/i,
	/No matching sessions found for message/i,
	/Closing open session in favor of incoming prekey bundle/i,
	/Closing session:/i,
	/Opening session:/i,
	/Removing old closed session/i,
	/Migrating session to:/i
]

let installed = false

export const installSignalLogFilter = (opts: { quiet?: boolean } = {}) => {
	if (installed || (globalThis as any).__nyxSignalFilter) return
	installed = true
	;(globalThis as any).__nyxSignalFilter = true

	let suppressed = 0
	let timer: ReturnType<typeof setTimeout> | undefined

	const flush = () => {
		timer = undefined
		if (!suppressed) return
		const n = suppressed
		suppressed = 0
		if (!opts.quiet) {
			original.log(
				`[nyxcorebailey] ${n} old message${n === 1 ? '' : 's'} could not be decrypted (the session was idle for a while) - skipped.`
			)
		}
	}

	const text = (args: unknown[]) =>
		args.map(a => (typeof a === 'string' ? a : a instanceof Error ? `${a.name}: ${a.message}` : '')).join(' ')

	const original = { log: console.log.bind(console) }
	for (const level of ['log', 'info', 'warn', 'error'] as const) {
		const fn = (console as any)[level].bind(console)
		;(console as any)[level] = (...args: unknown[]) => {
			const t = text(args)
			if (t && NOISE.some(re => re.test(t))) {
				suppressed++
				if (timer) clearTimeout(timer)
				timer = setTimeout(flush, 2500)
				;(timer as any)?.unref?.()
				return
			}

			return fn(...args)
		}
	}
}
