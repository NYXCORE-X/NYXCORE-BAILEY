/**
 * Picture slides: a swipeable carousel of image cards (like a slideshow), with an album fallback.
 *
 * mode 'carousel' (default): ONE interactive message whose cards scroll sideways. Each card has a picture,
 *   a text and optional buttons. Needs the <biz> routing node, which the message sender adds for carousels.
 *   WhatsApp decides who can SEE it: it renders on WhatsApp Web / Desktop, may render on Android, and is
 *   reported to show only the text on iPhone. Use mode 'album' when the viewer is on iPhone.
 * mode 'album': the normal grouped album bubble (always works on every account).
 */
import { generateMessageIDV2 } from '../../Utils/generics'
import { generateWAMessageFromContent, prepareWAMessageMedia } from '../../Utils/messages'
import type { AnySock } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SlideButton {
	/** button text */
	text: string
	/** opens this link when tapped */
	url?: string
	/** or copies this text when tapped */
	copy?: string
	/** or sends this id back as a quick reply */
	id?: string
}

export interface Slide {
	/** the picture: { url }, a Buffer, or a stream */
	image: any
	/** bold line on the card */
	title?: string
	/** text under the picture */
	caption?: string
	/** small grey line at the bottom of the card */
	footer?: string
	buttons?: SlideButton[]
	/** a short sound clip on the card (ogg/opus, mp3 or m4a): a Buffer or { url }. Experimental. */
	audio?: any
	/** mimetype of the audio (default audio/ogg; codecs=opus) */
	audioMimetype?: string
}

export interface SendSlidesOptions {
	/** text above the carousel */
	text?: string
	/** small grey line under the whole carousel */
	footer?: string
	/** 'carousel' (default) or 'album' */
	mode?: 'carousel' | 'album'
	quoted?: any
}

export const MAX_SLIDES = 10

/** One button as a native-flow button. */
export const slideButton = (b: SlideButton) => {
	if (!b?.text) throw new Error('A slide button needs text.')
	if (b.url) {
		return {
			name: 'cta_url',
			buttonParamsJson: JSON.stringify({ display_text: b.text, url: b.url, merchant_url: b.url })
		}
	}

	if (b.copy) {
		return { name: 'cta_copy', buttonParamsJson: JSON.stringify({ display_text: b.text, copy_code: b.copy }) }
	}

	return {
		name: 'quick_reply',
		buttonParamsJson: JSON.stringify({ display_text: b.text, id: b.id ?? b.text })
	}
}

const cardText = (s: Slide) => [s.title ? `*${s.title}*` : '', s.caption || ''].filter(Boolean).join('\n')

export const makeSlides = (sock: AnySock) => {
	const sendSlides = async (jid: string, slides: Slide[], opts: SendSlidesOptions = {}) => {
		if (!Array.isArray(slides) || slides.length < 2) throw new Error('Slides need at least 2 pictures.')
		if (slides.length > MAX_SLIDES) throw new Error(`WhatsApp shows at most ${MAX_SLIDES} slides in one carousel.`)
		for (const s of slides) if (!s?.image) throw new Error('Every slide needs an image.')

		if (opts.mode === 'album') {
			return sock.sendAlbum(
				jid,
				slides.map(s => ({ image: s.image, caption: cardText(s) || undefined })),
				opts.quoted ? { quoted: opts.quoted } : {}
			)
		}

		const cards: any[] = []
		for (const s of slides) {
			const media = await prepareWAMessageMedia({ image: s.image } as any, { upload: sock.waUploadToServer } as any)
			// a sound clip lives in the footer of the card, the only place a card can carry audio
			let footer: any = s.footer ? { text: s.footer } : undefined
			if (s.audio) {
				const sound = await prepareWAMessageMedia(
					{ audio: s.audio, ptt: false, mimetype: s.audioMimetype || 'audio/ogg; codecs=opus' } as any,
					{ upload: sock.waUploadToServer } as any
				)
				footer = { ...(footer || {}), hasMediaAttachment: true, audioMessage: sound.audioMessage }
			}

			cards.push({
				header: { hasMediaAttachment: true, imageMessage: media.imageMessage },
				body: { text: cardText(s) || ' ' },
				...(footer ? { footer } : {}),
				nativeFlowMessage: { buttons: (s.buttons || []).map(slideButton), messageParamsJson: '', messageVersion: 1 }
			})
		}

		const me = sock.authState?.creds?.me?.id
		const msg = generateWAMessageFromContent(
			jid,
			{
				viewOnceMessage: {
					message: {
						messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
						interactiveMessage: {
							body: { text: opts.text || ' ' },
							...(opts.footer ? { footer: { text: opts.footer } } : {}),
							carouselMessage: { cards, messageVersion: 1 }
						}
					}
				}
			} as any,
			{ userJid: me, messageId: generateMessageIDV2(me), quoted: opts.quoted } as any
		)
		await sock.relayMessage(jid, msg.message!, { messageId: msg.key.id! })
		return msg
	}

	return { sendSlides }
}
