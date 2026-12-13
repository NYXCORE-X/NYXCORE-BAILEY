/**
 * Animated WebP detection — ported from official Baileys 7.2.x
 * Same check as WA Web's WAWebWebp.isAnimatedWebp:
 * a RIFF/WEBP file whose first chunk is VP8X, with the animation bit (0x02) set.
 */
import { promises as fs } from 'fs'

const WEBP_ANIMATION_HEADER_LENGTH = 21

export const isAnimatedWebp = (buffer: Buffer | Uint8Array): boolean =>
	buffer.length >= WEBP_ANIMATION_HEADER_LENGTH &&
	Buffer.from(buffer.subarray(0, 4)).toString('latin1') === 'RIFF' &&
	Buffer.from(buffer.subarray(8, 12)).toString('latin1') === 'WEBP' &&
	Buffer.from(buffer.subarray(12, 16)).toString('latin1') === 'VP8X' &&
	(buffer[20]! & 0x02) !== 0

/** Reads the WebP header of a file on disk and checks it with {@link isAnimatedWebp} */
export const isAnimatedWebpFile = async (filePath: string): Promise<boolean> => {
	const file = await fs.open(filePath, 'r')
	try {
		const header = Buffer.alloc(WEBP_ANIMATION_HEADER_LENGTH)
		const { bytesRead } = await file.read(header, 0, header.length, 0)
		return isAnimatedWebp(header.subarray(0, bytesRead))
	} finally {
		await file.close()
	}
}
