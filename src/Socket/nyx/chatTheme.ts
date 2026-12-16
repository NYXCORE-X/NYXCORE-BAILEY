/**
 * Chat themes: the colour / wallpaper of one chat. WhatsApp shares a chat's theme between both people in it, so it is
 * sent as a protocol message (ProtocolMessage.chatThemeSetting) to the chat, like the official client does.
 */
import { proto } from '../../../WAProto/index.js'
import { generateMessageIDV2 } from '../../Utils/generics'
import { generateWAMessageFromContent, prepareWAMessageMedia } from '../../Utils/messages'
import type { AnySock } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

export type ChatWallpaper =
	| { type: 'default'; doodle?: boolean }
	/** a plain colour (hex like #1f6feb); the dark colour is used in dark mode (defaults to the same colour) */
	| { type: 'solid'; light: string; dark?: string; doodle?: boolean; doodleLight?: string; doodleDark?: string }
	/** one of WhatsApp's own wallpapers, by its id */
	| { type: 'stock'; id: string; dim?: number }
	/** one of WhatsApp's animated wallpapers, by its id */
	| { type: 'animated'; id: string; dim?: number }
	/** your own picture (a Buffer or { url }); it is uploaded first. Portrait 9:16 works best. dim 0-1 darkens it. */
	| { type: 'image'; image: Buffer | { url: string }; dim?: number }

export interface ChatThemeOptions {
	/** remove the theme and go back to the default */
	clear?: boolean
	/** WhatsApp colour scheme id (the chat bubble colours), optional */
	colorSchemeId?: string
	wallpaper?: ChatWallpaper
}

/** '#rrggbb' / 'rrggbb' / '#aarrggbb' / number -> 32 bit ARGB, opaque when no alpha is given */
export const hexToArgb = (c: string | number): number => {
	if (typeof c === 'number') return c >>> 0
	const h = String(c).trim().replace(/^#/, '')
	if (/^[0-9a-f]{6}$/i.test(h)) return (0xff000000 | parseInt(h, 16)) >>> 0
	if (/^[0-9a-f]{8}$/i.test(h)) return parseInt(h, 16) >>> 0
	throw new Error(`"${c}" is not a colour, use hex like #1f6feb`)
}

/** Builds the ChatThemeSetting object (exported so it can be tested without a socket). */
export const buildChatThemeSetting = (opts: ChatThemeOptions, now = Date.now(), uploaded?: any) => {
	const out: any = { settingTimestampMs: now }
	if (opts.clear) {
		out.clearTheme = true
		return out
	}

	if (opts.colorSchemeId) out.colorSchemeId = opts.colorSchemeId
	const w = opts.wallpaper
	if (w) {
		if (w.type === 'default') out.defaultWallpaper = { isDoodleEnabled: w.doodle ?? true }
		else if (w.type === 'solid') {
			const light = hexToArgb(w.light)
			out.solidColor = {
				backgroundLightArgb: light,
				backgroundDarkArgb: w.dark ? hexToArgb(w.dark) : light,
				isDoodleEnabled: w.doodle ?? false,
				...(w.doodleLight ? { doodleLightArgb: hexToArgb(w.doodleLight) } : {}),
				...(w.doodleDark ? { doodleDarkArgb: hexToArgb(w.doodleDark) } : {})
			}
		} else if (w.type === 'stock') out.stockImage = { stockImageId: w.id, dimLevel: w.dim ?? 0 }
		else if (w.type === 'animated') out.animatedWallpaper = { animatedWallpaperId: w.id, dimLevel: w.dim ?? 0 }
		else if (w.type === 'image') {
			if (!uploaded) throw new Error('the picture has to be uploaded first')
			out.customImage = { ...uploaded, dimLevel: w.dim ?? 0 }
		}
	} else if (!opts.colorSchemeId) {
		throw new Error('Give a wallpaper, a colorSchemeId, or clear: true')
	}

	return out
}

export const makeChatTheme = (sock: AnySock) => {
	/** Set (or clear) the theme of a chat. Experimental: built from the official protocol, not yet confirmed on every account. */
	const setChatTheme = async (jid: string, opts: ChatThemeOptions) => {
		let uploaded: any
		if (opts.wallpaper?.type === 'image') {
			// the picture is stored on WhatsApp's media servers like an image message, the theme only carries its key and path
			const media = await prepareWAMessageMedia(
				{ image: opts.wallpaper.image } as any,
				{
					upload: sock.waUploadToServer
				} as any
			)
			const im: any = media.imageMessage
			uploaded = {
				directPath: im.directPath,
				mediaKey: im.mediaKey,
				fileEncSha256: im.fileEncSha256,
				fileSha256: im.fileSha256
			}
		}

		const setting = buildChatThemeSetting(opts, Date.now(), uploaded)
		const me = sock.authState?.creds?.me?.id
		const content = { protocolMessage: { chatThemeSetting: setting } }
		const msg = generateWAMessageFromContent(
			jid,
			proto.Message.fromObject(content) as any,
			{
				userJid: me,
				messageId: generateMessageIDV2(me)
			} as any
		)
		await sock.relayMessage(jid, msg.message!, { messageId: msg.key.id! })
		return msg
	}

	const clearChatTheme = (jid: string) => setChatTheme(jid, { clear: true })

	return { setChatTheme, clearChatTheme }
}
