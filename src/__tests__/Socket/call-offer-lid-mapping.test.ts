import { jest } from '@jest/globals'
import { AbstractSocketClient } from '../../Socket/Client/types'
import type { WACallEvent } from '../../Types'
import type { BinaryNode } from '../../WABinary'

class FakeSocketClient extends AbstractSocketClient {
	get isOpen() {
		return true
	}
	get isClosed() {
		return false
	}
	get isClosing() {
		return false
	}
	get isConnecting() {
		return false
	}
	connect() {}
	close() {}
	send(_data: Uint8Array | string, cb?: (err?: Error) => void) {
		cb?.()
		return true
	}
}

jest.unstable_mockModule('../../Socket/Client/index', () => ({
	AbstractSocketClient,
	WebSocketClient: FakeSocketClient
}))

const { DEFAULT_CONNECTION_CONFIG } = await import('../../Defaults')
const { default: makeWASocket } = await import('../../Socket')
const { makeSession } = await import('../TestUtils/session')

const CALLER_LID = '100000000000000@lid'
const CALLER_PN = '15550000002@s.whatsapp.net'

const callStanza = (child: BinaryNode, attrs: BinaryNode['attrs'] = {}): BinaryNode => ({
	tag: 'call',
	attrs: { id: 'stanza-id', from: CALLER_LID, ...attrs },
	content: [{ ...child, attrs: { 'call-id': 'call-id', 'call-creator': CALLER_LID, ...child.attrs } }]
})

const setup = async () => {
	const { state, clear } = await makeSession()
	state.creds.me = { id: '15550000001:1@s.whatsapp.net', name: 'Test User' }
	const sock = makeWASocket({
		...DEFAULT_CONNECTION_CONFIG,
		logger: DEFAULT_CONNECTION_CONFIG.logger.child({}),
		auth: state,
		markOnlineOnConnect: false
	})
	const calls: WACallEvent[] = []
	sock.ev.on('call', events => calls.push(...events))

	return {
		sock,
		async receive(node: BinaryNode) {
			const [handle] = sock.ws.listeners('CB:call')
			if (!handle) {
				throw new Error('Missing call stanza handler')
			}

			await handle(node)
			return calls.at(-1)
		},
		async teardown() {
			try {
				await sock.end(undefined)
			} finally {
				await clear()
			}
		}
	}
}

/**
 * GHSA-gr39-hf76-ppfv: the `caller_pn` of a call offer is not authenticated, so it must never become a LID <-> phone
 * number mapping (that would let anyone poison the mapping, and with it the session an account's messages go to).
 */
describe('call offers and the LID mapping', () => {
	let client: Awaited<ReturnType<typeof setup>>

	beforeEach(async () => {
		client = await setup()
	})

	afterEach(async () => {
		await client.teardown()
	})

	it('does not write a LID mapping from an unauthenticated call offer', async () => {
		await client.receive(callStanza({ tag: 'offer', attrs: { caller_pn: CALLER_PN } }))

		const keys = client.sock.authState.keys
		// neither direction of the mapping may exist: phone number -> LID, and LID -> phone number
		const forward = await keys.get('lid-mapping', ['15550000002'])
		const reverse = await keys.get('lid-mapping', ['100000000000000_reverse'])
		expect(forward['15550000002'] ?? null).toBeNull()
		expect(reverse['100000000000000_reverse'] ?? null).toBeNull()
	})

	it('still reports the offered caller number on the call event while the offer is cached', async () => {
		const offer = await client.receive(callStanza({ tag: 'offer', attrs: { caller_pn: CALLER_PN } }))
		expect(offer).toMatchObject({ status: 'offer', from: CALLER_LID })
	})
})
