import { randomBytes } from 'crypto'
import { proto } from '../../../WAProto/index.js'
import { extractGroupAdminReports, extractGroupMetadata } from '../../Socket/groups'
import { aesDecryptGCM, aesEncryptGCM } from '../../Utils/crypto'
import { BufferJSON, generateRegistrationId } from '../../Utils/generics'
import { generateWAMessageContent } from '../../Utils/messages'
import {
	decryptEventResponse,
	decryptPollVote,
	encryptEventResponse,
	encryptPollVote
} from '../../Utils/process-message'
import type { BinaryNode } from '../../WABinary'

const key = { remoteJid: '123@g.us', fromMe: false, id: 'MSG1', participant: '5511@s.whatsapp.net' }

describe('requestLocation, keep and unkeep', () => {
	it('builds a location request', async () => {
		const m = await generateWAMessageContent({ requestLocation: true } as any, {} as any)
		expect(m.requestLocationMessage).toBeTruthy()
	})

	it('survives the wire', () => {
		const bytes = proto.Message.encode({ requestLocationMessage: {} }).finish()
		expect(proto.Message.decode(bytes).requestLocationMessage).toBeTruthy()
	})

	it('builds keep and unkeep from a message key', async () => {
		const keep = await generateWAMessageContent({ keep: key } as any, {} as any)
		expect(keep.keepInChatMessage?.keepType).toBe(proto.KeepType.KEEP_FOR_ALL)
		expect(keep.keepInChatMessage?.key?.id).toBe('MSG1')
		const undo = await generateWAMessageContent({ unkeep: key } as any, {} as any)
		expect(undo.keepInChatMessage?.keepType).toBe(proto.KeepType.UNDO_KEEP_FOR_ALL)
	})

	it('refuses keep without a key id', async () => {
		let failed = false
		try {
			await generateWAMessageContent({ keep: { remoteJid: 'x@g.us' } } as any, {} as any)
		} catch {
			failed = true
		}

		expect(failed).toBe(true)
	})
})

describe('encrypted answers', () => {
	const secret = new Uint8Array(randomBytes(32))
	it('an event answer decrypts to what was sent', () => {
		const enc = encryptEventResponse(
			{ response: proto.Message.EventResponseMessage.EventResponseType.GOING, timestampMs: 5, extraGuestCount: 2 },
			{ eventCreatorJid: 'a@s.whatsapp.net', eventMsgId: 'EV1', eventEncKey: secret, responderJid: 'b@s.whatsapp.net' }
		)
		const back = decryptEventResponse(enc, {
			eventCreatorJid: 'a@s.whatsapp.net',
			eventMsgId: 'EV1',
			eventEncKey: secret,
			responderJid: 'b@s.whatsapp.net'
		})
		expect(back.response).toBe(proto.Message.EventResponseMessage.EventResponseType.GOING)
		expect(back.extraGuestCount).toBe(2)
	})

	it('a poll vote decrypts to the chosen hashes', () => {
		const hash = new Uint8Array(randomBytes(32))
		const enc = encryptPollVote([hash], {
			pollCreatorJid: 'a@s.whatsapp.net',
			pollMsgId: 'P1',
			pollEncKey: secret,
			voterJid: 'b@s.whatsapp.net'
		})
		const back = decryptPollVote(enc, {
			pollCreatorJid: 'a@s.whatsapp.net',
			pollMsgId: 'P1',
			pollEncKey: secret,
			voterJid: 'b@s.whatsapp.net'
		})
		expect(Buffer.from(back.selectedOptions![0]!).toString('hex')).toBe(Buffer.from(hash).toString('hex'))
	})
})

describe('group reports and suspension', () => {
	const node = (content: BinaryNode[]): BinaryNode => ({ tag: 'iq', attrs: {}, content })
	it('reads who reported which message', () => {
		const reports = extractGroupAdminReports(
			node([
				{
					tag: 'reports',
					attrs: {},
					content: [
						{
							tag: 'report',
							attrs: { message_id: 'M1' },
							content: [
								{ tag: 'reporter', attrs: { jid: 'a@s.whatsapp.net', timestamp: '10' } },
								{ tag: 'reporter', attrs: {} }
							]
						},
						{ tag: 'report', attrs: {} }
					]
				}
			])
		)
		expect(reports).toEqual([{ messageId: 'M1', reporters: [{ jid: 'a@s.whatsapp.net', timestamp: 10 }] }])
		expect(extractGroupAdminReports(node([]))).toEqual([])
	})

	it('shows the report setting and a suspended group in the metadata', () => {
		const meta = extractGroupMetadata(
			node([
				{
					tag: 'group',
					attrs: { id: '1', subject: 's', creation: '1', s_t: '1', s_o: 'a@s.whatsapp.net' },
					content: [
						{ tag: 'allow_admin_reports', attrs: {} },
						{ tag: 'suspended', attrs: {} }
					]
				}
			])
		)
		expect(meta.allowAdminReports).toBe(true)
		expect(meta.suspended).toBe(true)
	})
})

describe('hardening', () => {
	it('rejects AES-GCM data shorter than the tag', () => {
		let failed = false
		try {
			aesDecryptGCM(new Uint8Array(5), new Uint8Array(32), new Uint8Array(12), new Uint8Array(0))
		} catch {
			failed = true
		}

		expect(failed).toBe(true)
		const iv = new Uint8Array(randomBytes(12))
		const k = new Uint8Array(randomBytes(32))
		const enc = aesEncryptGCM(Buffer.from('hello'), k, iv, new Uint8Array(0))
		expect(Buffer.from(aesDecryptGCM(enc, k, iv, new Uint8Array(0))).toString()).toBe('hello')
	})

	it('only turns real byte arrays into a Buffer', () => {
		const phoneKeyed = JSON.parse('{"5511999999999": 1, "5511888888888": 2}', BufferJSON.reviver)
		expect(Buffer.isBuffer(phoneKeyed)).toBe(false)
		const bytes = JSON.parse('{"0": 1, "1": 2, "2": 255}', BufferJSON.reviver)
		expect(Buffer.isBuffer(bytes)).toBe(true)
		expect(bytes.length).toBe(3)
		const outOfRange = JSON.parse('{"0": 1, "1": 300}', BufferJSON.reviver)
		expect(Buffer.isBuffer(outOfRange)).toBe(false)
	})

	it('registration ids use WhatsApp Web range 1..16380', () => {
		for (let i = 0; i < 200; i++) {
			const id = generateRegistrationId()
			expect(id >= 1 && id <= 16380).toBe(true)
		}
	})
})
