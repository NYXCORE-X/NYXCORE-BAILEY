import { describe, expect, it, jest } from '@jest/globals'
import { proto } from '../../../WAProto/index.js'
import { makeSoundSticker } from '../../Socket/nyx/soundSticker'
import { getContentType, normalizeMessageContent } from '../../Utils/messages'

const soundSticker = (): proto.IMessage => ({
	audioStickerMessage: {
		message: {
			stickerMessage: {
				url: 'https://mmg.whatsapp.net/sticker',
				mimetype: 'image/webp',
				isAnimated: true,
				audioMessage: { url: 'https://mmg.whatsapp.net/audio', mimetype: 'audio/ogg; codecs=opus', seconds: 3 }
			}
		}
	}
})

describe('sound sticker (audioStickerMessage)', () => {
	it('survives encode and decode, with the sound still inside the sticker', () => {
		const buf = proto.Message.encode(proto.Message.create(soundSticker())).finish()
		const back = proto.Message.decode(buf)
		const sticker = back.audioStickerMessage!.message!.stickerMessage!
		expect(sticker.isAnimated).toBe(true)
		expect(sticker.audioMessage!.seconds).toBe(3)
		expect(sticker.audioMessage!.mimetype).toBe('audio/ogg; codecs=opus')
	})

	it('survives a trip through plain objects', () => {
		const obj = proto.Message.toObject(proto.Message.create(soundSticker()))
		const again = proto.Message.fromObject(JSON.parse(JSON.stringify(obj)))
		expect(again.audioStickerMessage!.message!.stickerMessage!.audioMessage!.seconds).toBe(3)
	})

	it('leaves a normal sticker without sound alone', () => {
		const buf = proto.Message.encode(proto.Message.create({ stickerMessage: { url: 'x' } })).finish()
		const back = proto.Message.decode(buf)
		expect(back.stickerMessage!.audioMessage).toBeFalsy()
	})

	it('is unwrapped into a normal sticker message', () => {
		const normalized = normalizeMessageContent(soundSticker())
		expect(getContentType(normalized)).toBe('stickerMessage')
		expect(normalized?.stickerMessage?.audioMessage?.seconds).toBe(3)
	})
})

describe('sound sticker helpers', () => {
	const sock = {
		authState: { creds: { me: { id: '111:1@s.whatsapp.net' } } },
		waUploadToServer: jest.fn(),
		relayMessage: jest.fn(async () => 'ok')
	}
	const h = makeSoundSticker(sock)

	it('tells a sound sticker from a normal one', () => {
		expect(h.isSoundSticker({ message: soundSticker() })).toBe(true)
		expect(h.isSoundSticker(soundSticker())).toBe(true)
		expect(h.isSoundSticker({ message: { stickerMessage: { url: 'x' } } })).toBe(false)
		expect(h.isSoundSticker({ message: { conversation: 'hi' } })).toBe(false)
		expect(h.getSoundSticker({ message: soundSticker() })?.audioMessage?.seconds).toBe(3)
	})

	it('asks for both the picture and the sound before sending', async () => {
		const send = (o: Parameters<typeof h.sendSoundSticker>[1]) => h.sendSoundSticker('222@s.whatsapp.net', o)
		await expect(send({ sticker: undefined, audio: Buffer.from('a') })).rejects.toThrow(/sticker picture/)
		await expect(send({ sticker: Buffer.from('s'), audio: undefined })).rejects.toThrow(/audio clip/)
		expect(sock.relayMessage).not.toHaveBeenCalled()
	})

	it('has nothing to download from a sticker without sound', async () => {
		expect(await h.downloadSoundStickerAudio({ message: { stickerMessage: { url: 'x' } } })).toBeNull()
	})
})
