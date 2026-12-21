import { Boom } from '@hapi/boom'
import type { BinaryNode } from '../WABinary'
import { getBinaryNodeChild, S_WHATSAPP_NET } from '../WABinary'

const wMexQuery = (
	variables: Record<string, unknown>,
	queryId: string,
	query: (node: BinaryNode) => Promise<BinaryNode>,
	generateMessageTag: () => string
) => {
	return query({
		tag: 'iq',
		attrs: {
			id: generateMessageTag(),
			type: 'get',
			to: S_WHATSAPP_NET,
			xmlns: 'w:mex'
		},
		content: [
			{
				tag: 'query',
				attrs: { query_id: queryId },
				content: Buffer.from(JSON.stringify({ variables }), 'utf-8')
			}
		]
	})
}

/**
 * Reads the JSON a w:mex reply carries. WhatsApp sometimes puts a stray byte in front of it, so when a plain parse
 * fails the JSON object is cut out of the text. When there is no JSON at all, the error says what came instead.
 */
export const parseWMexContent = (content: unknown) => {
	const text =
		Buffer.isBuffer(content) || content instanceof Uint8Array ? Buffer.from(content).toString('utf8') : String(content)
	try {
		return JSON.parse(text)
	} catch (error) {
		const start = text.indexOf('{')
		const end = text.lastIndexOf('}')
		if (start >= 0 && end > start) {
			try {
				return JSON.parse(text.slice(start, end + 1))
			} catch {
				// falls through to the error below
			}
		}

		const preview = text
			.slice(0, 120)
			.replace(/[^\x20-\x7e]/g, c => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`)
		throw new Boom(`WhatsApp answered in a format Bailey cannot read: ${preview}`, {
			statusCode: 502,
			data: {
				preview,
				length: text.length,
				cause: (error as Error)?.message,
				// channel ids found in the unreadable answer, so a caller can still carry on
				newsletterIds: [...new Set([...text.matchAll(/(1203\d{10,16})@newsletter/g)].map(m => `${m[1]}@newsletter`))]
			}
		})
	}
}

export const executeWMexQuery = async <T>(
	variables: Record<string, unknown>,
	queryId: string,
	dataPath: string,
	query: (node: BinaryNode) => Promise<BinaryNode>,
	generateMessageTag: () => string
): Promise<T> => {
	const result = await wMexQuery(variables, queryId, query, generateMessageTag)
	const child = getBinaryNodeChild(result, 'result')
	if (child?.content) {
		const data = parseWMexContent(child.content)

		if (data.errors && data.errors.length > 0) {
			const errorMessages = data.errors.map((err: Error) => err.message || 'Unknown error').join(', ')
			const firstError = data.errors[0]
			const errorCode = firstError.extensions?.error_code || 400
			throw new Boom(`GraphQL server error: ${errorMessages}`, { statusCode: errorCode, data: firstError })
		}

		const response = dataPath ? data?.data?.[dataPath] : data?.data
		if (typeof response !== 'undefined') {
			return response as T
		}
	}

	const action = (dataPath || '').startsWith('xwa2_')
		? dataPath.substring(5).replace(/_/g, ' ')
		: dataPath?.replace(/_/g, ' ')
	throw new Boom(`Failed to ${action}, unexpected response structure.`, { statusCode: 400, data: result })
}
