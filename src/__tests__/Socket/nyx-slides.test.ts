import { describe, expect, it, jest } from '@jest/globals'
import { makeSlides, slideButton } from '../../Socket/nyx/slides'

/* eslint-disable @typescript-eslint/no-explicit-any */

const makeSock = () => {
	const sock: any = {
		authState: { creds: { me: { id: '111:2@s.whatsapp.net' } } },
		waUploadToServer: jest.fn(async () => ({ mediaUrl: 'https://mmg.whatsapp.net/x', directPath: '/v/x' })),
		relayMessage: jest.fn(async () => 'ok'),
		sendAlbum: jest.fn(async () => [])
	}
	return sock
}

const png = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
)

describe('slideButton', () => {
	it('builds link, copy and quick-reply buttons', () => {
		expect(slideButton({ text: 'Open', url: 'https://a.b' }).name).toBe('cta_url')
		expect(slideButton({ text: 'Copy', copy: 'ABC' }).name).toBe('cta_copy')
		const q = slideButton({ text: 'Pick', id: 'one' })
		expect(q.name).toBe('quick_reply')
		expect(JSON.parse(q.buttonParamsJson)).toEqual({ display_text: 'Pick', id: 'one' })
	})

	it('needs text', () => {
		expect(() => slideButton({ text: '' })).toThrow()
	})
})

describe('sendSlides', () => {
	it('rejects fewer than 2 or more than 10 slides and slides without a picture', async () => {
		const { sendSlides } = makeSlides(makeSock())
		await expect(sendSlides('a@g.us', [{ image: png }])).rejects.toThrow('at least 2')
		await expect(sendSlides('a@g.us', Array(11).fill({ image: png }))).rejects.toThrow('at most 10')
		await expect(sendSlides('a@g.us', [{ image: png }, {} as any])).rejects.toThrow('needs an image')
	})

	it('album mode hands the pictures to sendAlbum with their captions', async () => {
		const sock = makeSock()
		const { sendSlides } = makeSlides(sock)
		await sendSlides('a@g.us', [{ image: png, title: 'One', caption: 'first' }, { image: png }], { mode: 'album' })
		const items = sock.sendAlbum.mock.calls[0][1]
		expect(items).toHaveLength(2)
		expect(items[0].caption).toBe('*One*\nfirst')
		expect(items[1].caption).toBeUndefined()
		expect(sock.relayMessage).not.toHaveBeenCalled()
	})

	it('carousel mode sends one interactive message with a card per picture', async () => {
		const sock = makeSock()
		const { sendSlides } = makeSlides(sock)
		const msg = await sendSlides(
			'a@g.us',
			[
				{ image: png, title: 'Cat', caption: 'meow', buttons: [{ text: 'Open', url: 'https://a.b' }] },
				{ image: png, footer: 'dog' }
			],
			{ text: 'Pets', footer: 'swipe' }
		)
		expect(sock.relayMessage).toHaveBeenCalledTimes(1)
		const [, content] = sock.relayMessage.mock.calls[0] as any[]
		const im = content.viewOnceMessage.message.interactiveMessage
		expect(im.body.text).toBe('Pets')
		expect(im.footer.text).toBe('swipe')
		expect(im.carouselMessage.cards).toHaveLength(2)
		const card = im.carouselMessage.cards[0]
		expect(card.header.hasMediaAttachment).toBe(true)
		expect(card.header.imageMessage.url).toBeTruthy()
		expect(card.body.text).toBe('*Cat*\nmeow')
		expect(card.nativeFlowMessage.buttons[0].name).toBe('cta_url')
		expect(im.carouselMessage.cards[1].footer.text).toBe('dog')
		expect(msg.key.id).toBeTruthy()
	})
})
