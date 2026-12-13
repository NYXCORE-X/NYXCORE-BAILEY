import { describe, expect, it } from '@jest/globals'
import { DisconnectReason } from '../../Types'
import { getErrorCodeFromStreamError } from '../../Utils/generics'
import { isAnimatedWebp } from '../../Utils/webp-animated'
import type { BinaryNode } from '../../WABinary'

const streamError = (attrs: Record<string, string>, child?: BinaryNode): BinaryNode => ({
	tag: 'stream:error',
	attrs,
	content: child ? [child] : undefined
})

const codeOf = (node: BinaryNode) => getErrorCodeFromStreamError(node).statusCode

describe('getErrorCodeFromStreamError', () => {
	it('treats a bare stream error as a temporary connection loss', () => {
		expect(codeOf(streamError({}))).toBe(DisconnectReason.connectionLost)
		const ack: BinaryNode = { tag: 'ack', attrs: {} }
		expect(codeOf(streamError({}, ack))).toBe(DisconnectReason.connectionLost)
	})

	it('maps a replaced conflict to connectionReplaced and any other conflict to loggedOut', () => {
		const replaced: BinaryNode = { tag: 'conflict', attrs: { type: 'replaced' } }
		const other: BinaryNode = { tag: 'conflict', attrs: { type: 'device_removed' } }
		expect(codeOf(streamError({}, replaced))).toBe(DisconnectReason.connectionReplaced)
		expect(codeOf(streamError({}, other))).toBe(DisconnectReason.loggedOut)
	})

	it('maps code 516 to loggedOut and passes other codes through', () => {
		expect(codeOf(streamError({ code: '516' }))).toBe(DisconnectReason.loggedOut)
		expect(codeOf(streamError({ code: '515' }))).toBe(DisconnectReason.restartRequired)
		expect(codeOf(streamError({ code: '503' }))).toBe(503)
	})

	it('names a restart request', () => {
		expect(getErrorCodeFromStreamError(streamError({ code: '515' })).reason).toBe('restart required')
	})
})

describe('isAnimatedWebp', () => {
	const webp = (firstChunk: string, flags: number) => {
		const buf = Buffer.alloc(30)
		buf.write('RIFF', 0, 'latin1')
		buf.write('WEBP', 8, 'latin1')
		buf.write(firstChunk, 12, 'latin1')
		buf[20] = flags
		return buf
	}

	it('is true for an extended webp with the animation bit set', () => {
		expect(isAnimatedWebp(webp('VP8X', 0x02))).toBe(true)
	})

	it('is false without the animation bit, for other chunk types and for short or non-webp data', () => {
		expect(isAnimatedWebp(webp('VP8X', 0x00))).toBe(false)
		expect(isAnimatedWebp(webp('VP8 ', 0x02))).toBe(false)
		expect(isAnimatedWebp(Buffer.from('RIFF'))).toBe(false)
		expect(isAnimatedWebp(Buffer.alloc(40))).toBe(false)
	})
})
