import { proto } from '../../../WAProto/index.js'
import { buildChatThemeSetting, hexToArgb } from '../../Socket/nyx/chatTheme'

describe('chat theme', () => {
	it('hexToArgb makes opaque colours and accepts #aarrggbb', () => {
		expect(hexToArgb('#1f6feb')).toBe(0xff1f6feb)
		expect(hexToArgb('1f6feb')).toBe(0xff1f6feb)
		expect(hexToArgb('#801f6feb')).toBe(0x801f6feb)
		expect(() => hexToArgb('blue')).toThrow(/not a colour/)
	})

	it('builds a solid colour theme', () => {
		const s = buildChatThemeSetting({ wallpaper: { type: 'solid', light: '#112233', dark: '#445566' } }, 123)
		expect(s.settingTimestampMs).toBe(123)
		expect(s.solidColor.backgroundLightArgb).toBe(0xff112233)
		expect(s.solidColor.backgroundDarkArgb).toBe(0xff445566)
		expect(s.solidColor.isDoodleEnabled).toBe(false)
	})

	it('builds clear, stock and animated themes and refuses an empty one', () => {
		expect(buildChatThemeSetting({ clear: true }, 1)).toEqual({ settingTimestampMs: 1, clearTheme: true })
		expect(buildChatThemeSetting({ wallpaper: { type: 'stock', id: 'abc', dim: 0.5 } }, 1).stockImage).toEqual({
			stockImageId: 'abc',
			dimLevel: 0.5
		})
		expect(
			buildChatThemeSetting({ wallpaper: { type: 'animated', id: 'x' } }, 1).animatedWallpaper.animatedWallpaperId
		).toBe('x')
		expect(() => buildChatThemeSetting({})).toThrow(/wallpaper/)
	})

	it('a picture theme carries the uploaded key and path', () => {
		const up = {
			directPath: '/v/x',
			mediaKey: Buffer.from([1]),
			fileEncSha256: Buffer.from([2]),
			fileSha256: Buffer.from([3])
		}
		const s = buildChatThemeSetting({ wallpaper: { type: 'image', image: Buffer.from([0]), dim: 0.3 } }, 1, up)
		expect(s.customImage.directPath).toBe('/v/x')
		expect(s.customImage.dimLevel).toBe(0.3)
		expect(() => buildChatThemeSetting({ wallpaper: { type: 'image', image: Buffer.from([0]) } }, 1)).toThrow(
			/uploaded/
		)
	})

	it('the theme survives an encode / decode inside a ProtocolMessage', () => {
		const setting = buildChatThemeSetting(
			{ colorSchemeId: 'c1', wallpaper: { type: 'solid', light: '#112233', doodle: true, doodleLight: '#aabbcc' } },
			1765800000000
		)
		const bytes = proto.Message.ProtocolMessage.encode(
			proto.Message.ProtocolMessage.fromObject({ chatThemeSetting: setting })
		).finish()
		const back = proto.Message.ProtocolMessage.decode(bytes)
		expect(back.chatThemeSetting?.colorSchemeId).toBe('c1')
		expect(Number(back.chatThemeSetting?.settingTimestampMs)).toBe(1765800000000)
		expect(back.chatThemeSetting?.solidColor?.backgroundLightArgb).toBe(0xff112233)
		expect(back.chatThemeSetting?.solidColor?.isDoodleEnabled).toBe(true)
		expect(back.chatThemeSetting?.solidColor?.doodleLightArgb).toBe(0xffaabbcc)
		expect(back.chatThemeSetting?.stockImage).toBeFalsy()
	})
})
