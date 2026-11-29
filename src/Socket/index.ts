import { DEFAULT_CONNECTION_CONFIG } from '../Defaults'
import type { UserFacingSocketConfig } from '../Types'
import { installSignalLogFilter } from '../Utils/signal-log-filter'
import { makeCommunitiesSocket } from './communities'
import { makeNyxHelpers } from './nyx-helpers'

// export the last socket layer
const makeWASocket = (config: UserFacingSocketConfig) => {
	installSignalLogFilter()
	const newConfig = {
		...DEFAULT_CONNECTION_CONFIG,
		...config
	}

	const sock = makeCommunitiesSocket(newConfig)
	return Object.assign(sock, makeNyxHelpers(sock))
}

export default makeWASocket
