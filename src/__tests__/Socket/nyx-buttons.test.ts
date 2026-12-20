import { describe, expect, it, jest } from '@jest/globals'
import { interactiveButton, makeButtons, parseButtonReply } from '../../Socket/nyx/buttons'

/* eslint-disable @typescript-eslint/no-explicit-any */

const makeSock = (taps: any[] = []) => {
	const sock: any = {
		authState: { creds: { me: { id: '111:2@s.whatsapp.net' } } },
		waUploadToServer: jest.fn(async () => ({ mediaUrl: 'https://mmg.whatsapp.net/x', directPath: '/v/x' })),
		relayMessage: jest.fn(async () => 'ok'),
		waitForButton: jest.fn(async () => taps.shift() ?? null)
	}
	return sock
}

const sentFlow = (sock: any) => sock.relayMessage.mock.calls[0][1].viewOnceMessage.message.interactiveMessage

describe('interactiveButton', () => {
	it('builds every kind of button from the fields you fill', () => {
		expect(interactiveButton({ text: 'Open', url: 'https://a.b' }).name).toBe('cta_url')
		expect(interactiveButton({ text: 'Copy', copy: 'ABC' }).name).toBe('cta_copy')
		expect(interactiveButton({ text: 'Copy empty', copy: '' }).name).toBe('cta_copy')
		expect(interactiveButton({ text: 'Call', phone: '+234 815 075 4796' }).name).toBe('cta_call')
		expect(interactiveButton({ text: 'Where', location: true }).name).toBe('send_location')
		const q = interactiveButton({ text: 'Yes', id: 'y' })
		expect(q.name).toBe('quick_reply')
		expect(JSON.parse(q.buttonParamsJson)).toEqual({ display_text: 'Yes', id: 'y' })
		expect(JSON.parse(interactiveButton({ text: 'No' }).buttonParamsJson).id).toBe('No')
	})

	it('cleans the phone number and checks links', () => {
		const call = interactiveButton({ text: 'Call', phone: '+234 (815) 075-4796' })
		expect(JSON.parse(call.buttonParamsJson).phone_number).toBe('+2348150754796')
		expect(() => interactiveButton({ text: 'x', phone: '12' })).toThrow('phone number')
		expect(() => interactiveButton({ text: 'x', url: 'a.b/c' })).toThrow('http')
		expect(() => interactiveButton({ text: '' })).toThrow('needs text')
	})

	it('builds a pick list and checks its rows', () => {
		const b = interactiveButton({
			text: 'Pick',
			sections: [
				{
					title: 'Fruit',
					rows: [
						{ id: 'a', title: 'Apple', description: 'red' },
						{ id: 'b', title: 'Banana' }
					]
				}
			]
		})
		expect(b.name).toBe('single_select')
		const p = JSON.parse(b.buttonParamsJson)
		expect(p.title).toBe('Pick')
		expect(p.sections[0].rows).toEqual([
			{ id: 'a', title: 'Apple', description: 'red' },
			{ id: 'b', title: 'Banana' }
		])
		expect(() => interactiveButton({ text: 'x', sections: [{ rows: [] }] })).toThrow('at least one row')
		expect(() => interactiveButton({ text: 'x', sections: [{ rows: [{ id: '', title: 'A' }] }] })).toThrow(
			'id and a title'
		)
	})
})

describe('sendButtons', () => {
	it('sends a native-flow message with the buttons, footer and version 1', async () => {
		const sock = makeSock()
		const { sendButtons } = makeButtons(sock)
		await sendButtons('a@g.us', {
			text: 'Delete it?',
			title: 'Careful',
			footer: 'pick one',
			buttons: [
				{ text: 'Yes', id: 'y' },
				{ text: 'Site', url: 'https://a.b' }
			]
		})
		const im = sentFlow(sock)
		expect(im.body.text).toBe('Delete it?')
		expect(im.footer.text).toBe('pick one')
		expect(im.header).toEqual({ title: 'Careful', hasMediaAttachment: false })
		expect(im.nativeFlowMessage.messageVersion).toBe(1)
		expect(im.nativeFlowMessage.buttons.map((b: any) => b.name)).toEqual(['quick_reply', 'cta_url'])
	})

	it('puts a picture in the header', async () => {
		const sock = makeSock()
		const png = Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
			'base64'
		)
		await makeButtons(sock).sendButtons('a@g.us', { text: 'Look', image: png, buttons: [{ text: 'Ok' }] })
		const h = sentFlow(sock).header
		expect(h.hasMediaAttachment).toBe(true)
		expect(h.imageMessage).toBeTruthy()
	})

	it('writes the choices under the text when fallbackText is on', async () => {
		const sock = makeSock()
		await makeButtons(sock).sendButtons('a@g.us', {
			text: 'Pick',
			fallbackText: true,
			buttons: [{ text: 'One' }, { text: 'Site', url: 'https://a.b' }]
		})
		expect(sentFlow(sock).body.text).toBe('Pick\n\n1. One\n2. Site https://a.b')
	})

	it('rejects bad input: no text, no buttons, too many, two lists, repeated ids', async () => {
		const { sendButtons } = makeButtons(makeSock())
		await expect(sendButtons('a@g.us', { text: '', buttons: [{ text: 'a' }] })).rejects.toThrow('needs text')
		await expect(sendButtons('a@g.us', { text: 'x', buttons: [] })).rejects.toThrow('at least one')
		await expect(
			sendButtons('a@g.us', { text: 'x', buttons: Array.from({ length: 11 }, (_, i) => ({ text: `b${i}` })) })
		).rejects.toThrow('at most 10')
		const list = { text: 'l', sections: [{ rows: [{ id: 'a', title: 'A' }] }] }
		await expect(sendButtons('a@g.us', { text: 'x', buttons: [list, list] })).rejects.toThrow('Only one list')
		await expect(
			sendButtons('a@g.us', {
				text: 'x',
				buttons: [
					{ text: 'a', id: 'same' },
					{ text: 'b', id: 'same' }
				]
			})
		).rejects.toThrow('same id')
	})

	it('sendList is one list button', async () => {
		const sock = makeSock()
		await makeButtons(sock).sendList('a@g.us', {
			text: 'Menu',
			buttonText: 'Open',
			sections: [{ rows: [{ id: 'a', title: 'A' }] }]
		})
		const b = sentFlow(sock).nativeFlowMessage.buttons
		expect(b).toHaveLength(1)
		expect(b[0].name).toBe('single_select')
		expect(JSON.parse(b[0].buttonParamsJson).title).toBe('Open')
	})
})

describe('askButtons', () => {
	it('returns the tapped id and ignores a tap that belongs to another message', async () => {
		const sock = makeSock([{ id: 'old-menu-row' }, { id: 'y' }])
		const r = await makeButtons(sock).askButtons(
			'a@g.us',
			{
				text: 'Sure?',
				buttons: [
					{ text: 'Yes', id: 'y' },
					{ text: 'No', id: 'n' }
				]
			},
			{ from: 'u@s.whatsapp.net', timeout: 5000 }
		)
		expect(r.id).toBe('y')
		expect(sock.waitForButton).toHaveBeenCalledTimes(2)
		expect(sock.waitForButton.mock.calls[0][1]).toBe('u@s.whatsapp.net')
	})

	it('returns null when nobody taps in time', async () => {
		const sock = makeSock([])
		const r = await makeButtons(sock).askButtons(
			'a@g.us',
			{ text: 'Sure?', buttons: [{ text: 'Yes', id: 'y' }] },
			{ timeout: 50 }
		)
		expect(r.id).toBeNull()
	})

	it('accepts a row of a list as the answer', async () => {
		const sock = makeSock([{ id: 'b' }])
		const r = await makeButtons(sock).askButtons('a@g.us', {
			text: 'Fruit',
			buttons: [
				{
					text: 'Pick',
					sections: [
						{
							rows: [
								{ id: 'a', title: 'A' },
								{ id: 'b', title: 'B' }
							]
						}
					]
				}
			]
		})
		expect(r.id).toBe('b')
	})
})

describe('parseButtonReply', () => {
	it('reads every kind of reply, also inside wrappers', () => {
		expect(
			parseButtonReply({ message: { buttonsResponseMessage: { selectedButtonId: 'x', selectedDisplayText: 'X' } } })
		).toEqual({ id: 'x', text: 'X', kind: 'legacy_button' })
		expect(
			parseButtonReply({ message: { templateButtonReplyMessage: { selectedId: 't', selectedDisplayText: 'T' } } })?.kind
		).toBe('template')
		expect(
			parseButtonReply({ message: { listResponseMessage: { title: 'L', singleSelectReply: { selectedRowId: 'r' } } } })
		).toEqual({ id: 'r', text: 'L', kind: 'list' })
		const nf = (name: string, p: any) => ({
			message: { interactiveResponseMessage: { nativeFlowResponseMessage: { name, paramsJson: JSON.stringify(p) } } }
		})
		expect(parseButtonReply(nf('quick_reply', { id: 'q', display_text: 'Q' }))).toEqual({
			id: 'q',
			text: 'Q',
			kind: 'quick_reply'
		})
		expect(parseButtonReply(nf('single_select', { id: 'row1', title: 'Row' }))).toEqual({
			id: 'row1',
			text: 'Row',
			kind: 'list'
		})
		expect(
			parseButtonReply({
				message: { ephemeralMessage: { message: { buttonsResponseMessage: { selectedButtonId: 'w' } } } }
			})?.id
		).toBe('w')
	})

	it('returns null for anything that is not a button reply', () => {
		expect(parseButtonReply({ message: { conversation: 'hi' } })).toBeNull()
		expect(parseButtonReply(null)).toBeNull()
		expect(
			parseButtonReply({
				message: { interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: 'not json' } } }
			})
		).toBeNull()
	})
})
