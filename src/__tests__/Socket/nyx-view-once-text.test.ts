import { describe, expect, it, jest } from '@jest/globals'
import { generateWAMessageContent } from '../../Utils/messages'
import { getViewOnceText, makeViewOnceText } from '../../Socket/nyx/viewOnceText'

/* eslint-disable @typescript-eslint/no-explicit-any */

const makeSock = () => {
	const sock: any = {
		authState: { creds: { me: { id: '111:2@s.whatsapp.net' } } },
		relayMessage: jest.fn(async () => 'ok')
	}
	return sock
}

const sent = (sock: any) => sock.relayMessage.mock.calls[0][1]

describe('sendViewOnceText', () => {
	it('sends a flagged text inside the view-once wrapper', async () => {
		const sock = makeSock()
		await makeViewOnceText(sock).sendViewOnceText('a@s.whatsapp.net', 'the code is 4821')
		const ext = sent(sock).viewOnceMessage.message.extendedTextMessage
		expect(ext.text).toBe('the code is 4821')
		expect(ext.viewOnce).toBe(true)
	})

	it('wrap: false sends the flag without the wrapper', async () => {
		const sock = makeSock()
		await makeViewOnceText(sock).sendViewOnceText('a@s.whatsapp.net', 'x', { wrap: false })
		expect(sent(sock).viewOnceMessage).toBeUndefined()
		expect(sent(sock).extendedTextMessage.viewOnce).toBe(true)
	})

	it('adds mentions and rejects empty or too long text', async () => {
		const sock = makeSock()
		const { sendViewOnceText } = makeViewOnceText(sock)
		await sendViewOnceText('a@g.us', 'hi', { mentions: ['2348000000000@s.whatsapp.net'] })
		expect(sent(sock).viewOnceMessage.message.extendedTextMessage.contextInfo.mentionedJid).toEqual([
			'2348000000000@s.whatsapp.net'
		])
		await expect(sendViewOnceText('a@g.us', '   ')).rejects.toThrow('Give the text')
		await expect(sendViewOnceText('a@g.us', 'x'.repeat(4097))).rejects.toThrow('4096')
	})
})

describe('sendMessage({ text, viewOnce: true })', () => {
	it('also sets the flag on the text itself', async () => {
		const content: any = await generateWAMessageContent({ text: 'hello', viewOnce: true }, {} as any)
		expect(content.viewOnceMessage.message.extendedTextMessage.viewOnce).toBe(true)
		const normal: any = await generateWAMessageContent({ text: 'hello' }, {} as any)
		expect(normal.extendedTextMessage.viewOnce).toBeUndefined()
	})
})

describe('getViewOnceText', () => {
	it('reads a view-once text from any of the shapes, and ignores normal messages', () => {
		expect(
			getViewOnceText({
				message: { viewOnceMessage: { message: { extendedTextMessage: { text: 'a', viewOnce: true } } } }
			})
		).toBe('a')
		expect(
			getViewOnceText({ message: { viewOnceMessageV2: { message: { extendedTextMessage: { text: 'b' } } } } })
		).toBe('b')
		expect(getViewOnceText({ message: { extendedTextMessage: { text: 'c', viewOnce: true } } })).toBe('c')
		expect(getViewOnceText({ message: { extendedTextMessage: { text: 'normal' } } })).toBeNull()
		expect(getViewOnceText({ message: { conversation: 'hi' } })).toBeNull()
		expect(getViewOnceText({ message: { viewOnceMessage: { message: { imageMessage: {} } } } })).toBeNull()
		expect(getViewOnceText(null)).toBeNull()
	})
})
