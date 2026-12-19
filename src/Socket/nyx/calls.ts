/**
 * Voice and video calls through the separate `baileys-voip` package (not bundled: it is big and needs
 * `node-datachannel` and ffmpeg). This only loads it the first time you ask for it and hands it this socket.
 */
import type { AnySock } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

export const makeCalls = (sock: AnySock) => {
	let manager: any

	/** The call manager of `baileys-voip` for this socket: `place`, `placeGroupCall`, and an `incoming` event. */
	const getCallManager = async () => {
		if (manager) return manager
		let mod: any
		try {
			// optional package, imported by a variable name so the build does not need its types
			const pkg = 'baileys-voip'
			mod = await import(pkg)
		} catch {
			throw new Error('Calls need the extra package: npm i baileys-voip node-datachannel (and ffmpeg on the PATH).')
		}

		manager = mod.createCallManager(sock)
		return manager
	}

	return { getCallManager }
}
