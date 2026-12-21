/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from '@jest/globals'
import { parseWMexContent } from '../../Socket/mex'

describe('parseWMexContent', () => {
	it('reads plain JSON from a buffer or a string', () => {
		expect(parseWMexContent(Buffer.from('{"data":{"a":1}}'))).toEqual({ data: { a: 1 } })
		expect(parseWMexContent('{"data":2}')).toEqual({ data: 2 })
	})

	it('skips stray bytes in front of the JSON', () => {
		const withJunk = Buffer.concat([Buffer.from([0x08, 0x12]), Buffer.from('{"data":{"id":"120363@newsletter"}}')])
		expect(parseWMexContent(withJunk)).toEqual({ data: { id: '120363@newsletter' } })
	})

	it('says what came back when there is no JSON', () => {
		const bad = Buffer.concat([Buffer.from([0x1a]), Buffer.from('120363420000000000@newsletter')])
		expect(() => parseWMexContent(bad)).toThrow('cannot read')
		try {
			parseWMexContent(bad)
		} catch (error) {
			expect((error as any).data.preview).toContain('120363420000000000@newsletter')
			expect((error as any).output.statusCode).toBe(502)
			expect((error as any).data.newsletterIds).toEqual(['120363420000000000@newsletter'])
		}
	})
})
