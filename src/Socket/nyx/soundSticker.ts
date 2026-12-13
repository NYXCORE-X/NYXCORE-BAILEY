/**
 * Stickers with sound: a sticker (usually animated) that plays a short audio clip when tapped.
 * WhatsApp sends them as Message.audioStickerMessage, a wrapper around a normal stickerMessage that carries an
 * audioMessage. normalizeMessageContent unwraps it, so the sticker is a normal sticker for everything else and the
 * clip stays at stickerMessage.audioMessage.
 */
import { proto } from '../../../WAProto/index.js'
import { generateMessageIDV2 } from '../../Utils/generics'
import { generateWAMessageFromContent, normalizeMessageContent, prepareWAMessageMedia } from '../../Utils/messages'
import { downloadContentFromMessage } from '../../Utils/messages-media'
import { isAnimatedWebp } from '../../Utils/webp-animated'
import type { AnySock } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SoundStickerOptions {
	/** the sticker picture, a webp (animated ones look best): Buffer / { url } / { stream } */
	sticker: any
	/** the sound: Buffer / { url } / { stream }. Ogg/opus or mp3/m4a, a few seconds long */
	audio: any
	/** mimetype of the audio (default audio/ogg; codecs=opus) */
	audioMimetype?: string
	/** length of the audio in seconds (read from the file when left out) */
	seconds?: number
	/** the webp is animated (default: detected from the file, true when it cannot be checked) */
	isAnimated?: boolean
	emojis?: string[]
	quoted?: any
}

/** The sticker with its sound inside, or null when this message is not a sound sticker. */
export const getSoundSticker = (message: any): proto.Message.IStickerMessage | null => {
	const sticker = normalizeMessageContent(message?.message ?? message)?.stickerMessage
	return sticker?.audioMessage ? sticker : null
}

export const isSoundSticker = (message: any) => !!getSoundSticker(message)

export const makeSoundSticker = (sock: AnySock) => {
	/** Send a sticker that plays a sound. */
	const sendSoundSticker = async (jid: string, o: SoundStickerOptions) => {
		if (!o?.sticker) throw new Error('A sound sticker needs the sticker picture (webp).')
		if (!o?.audio) throw new Error('A sound sticker needs the audio clip.')
		const me = sock.authState.creds.me
		const upload = sock.waUploadToServer
		const stickerMedia = await prepareWAMessageMedia({ sticker: o.sticker } as any, { upload } as any)
		const audioMedia = await prepareWAMessageMedia(
			{
				audio: o.audio,
				ptt: false,
				mimetype: o.audioMimetype || 'audio/ogg; codecs=opus',
				...(o.seconds ? { seconds: o.seconds } : {})
			} as any,
			{ upload } as any
		)
		const sticker = stickerMedia.stickerMessage
		const audio = audioMedia.audioMessage
		if (!sticker || !audio) throw new Error('Could not prepare the sticker or its sound.')
		sticker.isAnimated = o.isAnimated ?? (Buffer.isBuffer(o.sticker) ? isAnimatedWebp(o.sticker) : true)
		sticker.audioMessage = audio
		const full = generateWAMessageFromContent(
			jid,
			proto.Message.create({ audioStickerMessage: { message: { stickerMessage: sticker } } }),
			{ userJid: me.id, quoted: o.quoted, messageId: generateMessageIDV2(me.id) }
		)
		await sock.relayMessage(jid, full.message!, { messageId: full.key.id! })
		return full
	}

	/** The sound of a received sound sticker as a Buffer (null when it has none). */
	const downloadSoundStickerAudio = async (message: any): Promise<Buffer | null> => {
		const audio = getSoundSticker(message)?.audioMessage
		if (!audio) return null
		const stream = await downloadContentFromMessage(audio as any, 'audio')
		const chunks: Buffer[] = []
		for await (const chunk of stream) chunks.push(chunk as Buffer)
		return Buffer.concat(chunks)
	}

	return { sendSoundSticker, downloadSoundStickerAudio, getSoundSticker, isSoundSticker }
}
