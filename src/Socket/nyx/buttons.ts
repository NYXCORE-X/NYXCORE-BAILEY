/**
 * Our own interactive buttons: no extra package needed.
 *
 *   sock.sendButtons(jid, { text, footer, buttons: [ { text: 'Yes', id: 'yes' }, { text: 'Site', url } ] })
 *   sock.sendList(jid, { text, buttonText: 'Pick one', sections: [ { title, rows: [ { id, title } ] } ] })
 *   const id = await sock.askButtons(jid, { text: 'Delete it?', buttons: [...] }, { from: sender })
 *   parseButtonReply(message)  ->  { id, text, kind } of a tapped button / list row, or null
 *
 * Buttons are sent as a native-flow interactive message. The sender adds the <biz> routing node for them
 * (see messages-send.ts), without which WhatsApp accepts the message but shows only the text.
 * WhatsApp decides which phones draw them: if a phone shows only the text, set `fallbackText: true` and the
 * choices are also written under the text as a numbered list.
 */
import { generateMessageIDV2 } from '../../Utils/generics'
import { generateWAMessageFromContent, normalizeMessageContent, prepareWAMessageMedia } from '../../Utils/messages'
import type { AnySock } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface ListRow {
	/** sent back when this row is picked */
	id: string
	title: string
	description?: string
}

export interface ListSection {
	title?: string
	rows: ListRow[]
}

/**
 * One button. Which kind it is depends on the field you fill:
 * `url` opens a link, `copy` copies text, `phone` starts a call, `sections` opens a pick list,
 * `location` asks for the person's location, anything else is a quick reply that sends `id` back.
 */
export interface InteractiveButton {
	text: string
	id?: string
	url?: string
	copy?: string
	phone?: string
	sections?: ListSection[]
	location?: boolean
}

export interface SendButtonsOptions {
	/** the message text */
	text: string
	/** bold line above the text (or the file name line when a document is attached) */
	title?: string
	/** small grey line at the bottom */
	footer?: string
	/** a picture / video / document on top: { url } or a Buffer */
	image?: any
	video?: any
	document?: any
	mimetype?: string
	fileName?: string
	buttons: InteractiveButton[]
	/** also write the choices as a numbered list under the text, for phones that do not draw buttons */
	fallbackText?: boolean
	quoted?: any
}

export interface SendListOptions {
	text: string
	/** the label on the button that opens the list (default "Choose") */
	buttonText?: string
	title?: string
	footer?: string
	sections: ListSection[]
	quoted?: any
}

export interface ButtonReply {
	/** the id of the button or row that was tapped */
	id: string
	/** the label that was shown, when WhatsApp sends it back */
	text: string
	kind: 'quick_reply' | 'list' | 'legacy_button' | 'template'
}

export const MAX_BUTTONS = 10
export const MAX_LIST_ROWS = 10 * 10

/** Turns one button into its native-flow form. */
export const interactiveButton = (b: InteractiveButton) => {
	if (!b?.text) throw new Error('A button needs text.')
	if (b.url) {
		if (!/^https?:\/\//i.test(b.url))
			throw new Error('A link button needs a full address starting with http:// or https://.')
		return {
			name: 'cta_url',
			buttonParamsJson: JSON.stringify({ display_text: b.text, url: b.url, merchant_url: b.url })
		}
	}

	if (b.copy !== undefined) {
		return { name: 'cta_copy', buttonParamsJson: JSON.stringify({ display_text: b.text, copy_code: String(b.copy) }) }
	}

	if (b.phone) {
		const phone = String(b.phone).replace(/[^0-9+]/g, '')
		if (phone.replace(/\D/g, '').length < 6) throw new Error('A call button needs a phone number.')
		return { name: 'cta_call', buttonParamsJson: JSON.stringify({ display_text: b.text, phone_number: phone }) }
	}

	if (b.location) {
		return { name: 'send_location', buttonParamsJson: JSON.stringify({ display_text: b.text }) }
	}

	if (b.sections) {
		let rows = 0
		const sections = b.sections.map(s => {
			if (!s?.rows?.length) throw new Error('A list section needs at least one row.')
			return {
				...(s.title ? { title: s.title } : {}),
				rows: s.rows.map(r => {
					if (!r?.id || !r?.title) throw new Error('Every list row needs an id and a title.')
					rows++
					return { id: r.id, title: r.title, ...(r.description ? { description: r.description } : {}) }
				})
			}
		})
		if (!rows) throw new Error('A list needs at least one row.')
		if (rows > MAX_LIST_ROWS) throw new Error(`A list holds at most ${MAX_LIST_ROWS} rows.`)
		return { name: 'single_select', buttonParamsJson: JSON.stringify({ title: b.text, sections }) }
	}

	return { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: b.text, id: b.id ?? b.text }) }
}

/** Reads a tapped button or list row out of an incoming message. Returns null when it is not a button reply. */
export const parseButtonReply = (message: any): ButtonReply | null => {
	const c = normalizeMessageContent(message?.message ?? message) as any
	if (!c) return null

	const legacy = c.buttonsResponseMessage
	if (legacy?.selectedButtonId) {
		return { id: legacy.selectedButtonId, text: legacy.selectedDisplayText || '', kind: 'legacy_button' }
	}

	const tpl = c.templateButtonReplyMessage
	if (tpl?.selectedId) return { id: tpl.selectedId, text: tpl.selectedDisplayText || '', kind: 'template' }

	const list = c.listResponseMessage
	if (list?.singleSelectReply?.selectedRowId) {
		return { id: list.singleSelectReply.selectedRowId, text: list.title || '', kind: 'list' }
	}

	const nf = c.interactiveResponseMessage?.nativeFlowResponseMessage
	if (nf?.paramsJson) {
		try {
			const p = JSON.parse(nf.paramsJson)
			const id = p?.id ?? p?.selectedRowId ?? p?.selected_row_id
			if (id !== undefined && id !== null && id !== '') {
				const kind = nf.name === 'single_select' ? 'list' : 'quick_reply'
				return {
					id: String(id),
					text: p?.display_text || p?.title || c.interactiveResponseMessage?.body?.text || '',
					kind
				}
			}
		} catch {}
	}

	return null
}

const numbered = (buttons: InteractiveButton[]) =>
	buttons
		.map((b, i) => {
			if (b.sections)
				return b.sections
					.flatMap(s => s.rows.map(r => `• ${r.title}${r.description ? ` - ${r.description}` : ''}`))
					.join('\n')
			const extra = b.url ? ` ${b.url}` : b.copy !== undefined ? ` ${b.copy}` : b.phone ? ` ${b.phone}` : ''
			return `${i + 1}. ${b.text}${extra}`
		})
		.join('\n')

export const makeButtons = (sock: AnySock) => {
	const sendButtons = async (jid: string, opts: SendButtonsOptions) => {
		if (!opts?.text) throw new Error('A button message needs text.')
		if (!Array.isArray(opts.buttons) || !opts.buttons.length) throw new Error('Add at least one button.')
		if (opts.buttons.length > MAX_BUTTONS) throw new Error(`WhatsApp shows at most ${MAX_BUTTONS} buttons.`)
		if (opts.buttons.filter(b => b.sections).length > 1) throw new Error('Only one list button fits in a message.')
		const ids = opts.buttons
			.filter(b => !b.url && b.copy === undefined && !b.phone && !b.sections && !b.location)
			.map(b => b.id ?? b.text)
		if (new Set(ids).size !== ids.length) throw new Error('Two quick-reply buttons share the same id.')

		const buttons = opts.buttons.map(interactiveButton)

		let header: any
		const kind = opts.image ? 'image' : opts.video ? 'video' : opts.document ? 'document' : undefined
		if (kind) {
			const media = await prepareWAMessageMedia(
				{
					[kind]: opts[kind],
					...(kind === 'document'
						? { mimetype: opts.mimetype || 'application/octet-stream', fileName: opts.fileName }
						: {})
				} as any,
				{ upload: sock.waUploadToServer } as any
			)
			header = {
				title: opts.title || '',
				hasMediaAttachment: true,
				...(kind === 'image' ? { imageMessage: media.imageMessage } : {}),
				...(kind === 'video' ? { videoMessage: media.videoMessage } : {}),
				...(kind === 'document' ? { documentMessage: media.documentMessage } : {})
			}
		} else if (opts.title) {
			header = { title: opts.title, hasMediaAttachment: false }
		}

		const text = opts.fallbackText ? `${opts.text}\n\n${numbered(opts.buttons)}` : opts.text
		const me = sock.authState?.creds?.me?.id
		const msg = generateWAMessageFromContent(
			jid,
			{
				viewOnceMessage: {
					message: {
						messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
						interactiveMessage: {
							...(header ? { header } : {}),
							body: { text },
							...(opts.footer ? { footer: { text: opts.footer } } : {}),
							nativeFlowMessage: { buttons, messageParamsJson: '', messageVersion: 1 }
						}
					}
				}
			} as any,
			{ userJid: me, messageId: generateMessageIDV2(me), quoted: opts.quoted } as any
		)
		await sock.relayMessage(jid, msg.message!, { messageId: msg.key.id! })
		return msg
	}

	const sendList = (jid: string, opts: SendListOptions) =>
		sendButtons(jid, {
			text: opts.text,
			title: opts.title,
			footer: opts.footer,
			quoted: opts.quoted,
			buttons: [{ text: opts.buttonText || 'Choose', sections: opts.sections }]
		})

	/**
	 * Sends the buttons and waits for a tap. Resolves with the tapped id, or null when nobody tapped in time.
	 * `from` limits who may answer (a jid, or a list of jids); `timeout` is in ms (default 60000).
	 */
	const askButtons = async (
		jid: string,
		opts: SendButtonsOptions,
		answer: { from?: string | string[]; timeout?: number } = {}
	) => {
		const sent = await sendButtons(jid, opts)
		const valid = new Set<string>()
		for (const b of opts.buttons) {
			if (b.sections) for (const s of b.sections) for (const r of s.rows) valid.add(r.id)
			else if (!b.url && b.copy === undefined && !b.phone && !b.location) valid.add(b.id ?? b.text)
		}

		const deadline = Date.now() + (answer.timeout ?? 60_000)
		while (Date.now() < deadline) {
			const got = await sock.waitForButton(jid, answer.from, { timeout: deadline - Date.now() })
			if (!got) return { id: null, message: sent }
			// only a tap that belongs to THESE buttons counts, a tap on an older message is ignored
			if (valid.has(got.id)) return { id: got.id as string, message: sent }
		}

		return { id: null, message: sent }
	}

	return { sendButtons, sendList, askButtons }
}
