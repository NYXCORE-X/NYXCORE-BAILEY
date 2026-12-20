/**
 * Our own interactive buttons: no extra package needed.
 *
 *   sock.sendButtons(jid, { text, footer, buttons: [ { text: 'Yes', id: 'yes' }, { text: 'Site', url } ] })
 *   sock.sendList(jid, { text, buttonText: 'Pick one', sections: [ { title, rows: [ { id, title } ] } ] })
 *   const { id } = await sock.askButtons(jid, { text: 'Delete it?', buttons: [...] }, { from: sender })
 *   const yes = await sock.sendConfirm(jid, { text: 'Delete it?' })      // true / false / null (no answer)
 *   parseButtonReply(message)  ->  { id, text, kind } of a tapped button / list row, or null
 *
 * Buttons are sent as a native-flow interactive message. The sender adds the <biz> routing node for them
 * (see messages-send.ts), without which WhatsApp accepts the message but shows only the text.
 * WhatsApp decides which phones draw them: if a phone shows only the text, set `fallbackText: true` and the
 * choices are also written under the text as a numbered list.
 *
 * IMPORTANT: WhatsApp greys out quick-reply buttons and lists on a message the SAME account sent, so a person
 * cannot tap them on the bot's own phone. `askButtons` therefore also accepts a TYPED answer (the number, the
 * button text or the id) and turns this on by itself when it is asked in reply to a message from the bot's own
 * account. Link, copy and call buttons always work.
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
	/** a "Remind me" button: WhatsApp asks the person when. The value is the reminder id. */
	reminder?: string
	/** cancels the reminder with this id */
	cancelReminder?: string
	/** opens this page inside WhatsApp (experimental, not confirmed on every phone) */
	webview?: string
	/** or pass any native-flow button yourself, exactly as WhatsApp wants it */
	name?: string
	buttonParamsJson?: string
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
	/** with fallbackText: add "Reply with the number." (askButtons does this when typed answers are on) */
	typedHint?: boolean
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
	if (b?.name && b?.buttonParamsJson) return { name: b.name, buttonParamsJson: b.buttonParamsJson }
	if (!b?.text) throw new Error('A button needs text.')
	if (b.reminder) {
		return { name: 'cta_reminder', buttonParamsJson: JSON.stringify({ display_text: b.text, id: String(b.reminder) }) }
	}

	if (b.cancelReminder) {
		return {
			name: 'cta_cancel_reminder',
			buttonParamsJson: JSON.stringify({ display_text: b.text, id: String(b.cancelReminder) })
		}
	}

	if (b.webview) {
		if (!/^https:\/\//i.test(b.webview)) throw new Error('A webview button needs an https:// address.')
		return {
			name: 'open_webview',
			buttonParamsJson: JSON.stringify({ title: b.text, link: { in_app_webview: true, url: b.webview } })
		}
	}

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

/** True for the buttons a person answers by tapping (quick replies and list rows). */
const isAnswer = (b: InteractiveButton) =>
	!b.url &&
	b.copy === undefined &&
	!b.phone &&
	!b.location &&
	!b.reminder &&
	!b.cancelReminder &&
	!b.webview &&
	!(b.name && b.buttonParamsJson)

/** Every answer a person can give, in the order they are shown: { id, label } */
export const buttonChoices = (buttons: InteractiveButton[]) => {
	const out: { id: string; label: string; description?: string }[] = []
	for (const b of buttons) {
		if (b.sections) {
			for (const s of b.sections)
				for (const r of s.rows) out.push({ id: r.id, label: r.title, description: r.description })
		} else if (isAnswer(b)) {
			out.push({ id: b.id ?? b.text, label: b.text })
		}
	}

	return out
}

/** The same choices as plain text: answers are numbered, links / copy / call are listed with their value. */
const numbered = (buttons: InteractiveButton[], typed: boolean) => {
	const lines = buttonChoices(buttons).map(
		(c, i) => `${i + 1}. ${c.label}${c.description ? ` - ${c.description}` : ''}`
	)
	// the button text often starts with its own emoji already: do not put a second one in front
	const icon = (emoji: string, text: string) => (/^\p{Extended_Pictographic}/u.test(text) ? '' : `${emoji} `)
	for (const b of buttons) {
		if (b.url) lines.push(`${icon('🔗', b.text)}${b.text}: ${b.url}`)
		else if (b.copy !== undefined) lines.push(`${icon('📋', b.text)}${b.text}: ${b.copy}`)
		else if (b.phone) lines.push(`${icon('📞', b.text)}${b.text}: ${b.phone}`)
		else if (b.webview) lines.push(`${icon('🌐', b.text)}${b.text}: ${b.webview}`)
	}

	return lines.join('\n') + (typed && buttonChoices(buttons).length ? '\n\n_Reply with the number._' : '')
}

const norm = (t: string) =>
	String(t ?? '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()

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

		const text = opts.fallbackText ? `${opts.text}\n\n${numbered(opts.buttons, !!opts.typedHint)}` : opts.text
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
	 * Sends the buttons and waits for the answer. Resolves with `{ id, message }`: the tapped id, or `id: null`
	 * when nobody answered in time. `from` limits who may answer (a jid or a list), `timeout` is in ms (60000).
	 * `typed` also accepts a typed answer (the number, the button text or the id). It is on by itself when this is
	 * asked in reply to a message from the bot's own account, because WhatsApp does not let that account tap
	 * quick replies or lists. Only an answer that belongs to THESE buttons counts.
	 */
	const askButtons = async (
		jid: string,
		opts: SendButtonsOptions,
		answer: { from?: string | string[]; timeout?: number; typed?: boolean } = {}
	) => {
		const typed = answer.typed ?? !!opts.quoted?.key?.fromMe
		const sent = await sendButtons(
			jid,
			typed ? { ...opts, fallbackText: opts.fallbackText ?? true, typedHint: true } : opts
		)
		const choices = buttonChoices(opts.buttons)
		const byId = new Set(choices.map(c => c.id))
		const me = sock.user?.id ? sock.user.id.split(':')[0]!.split('@')[0] : ''
		const wanted = answer.from ? (Array.isArray(answer.from) ? answer.from : [answer.from]) : []
		const num = (j?: string | null) =>
			String(j || '')
				.split('@')[0]!
				.split(':')[0]
		const fromOk = (m: any) => {
			if (!wanted.length) return true
			if (m.key.fromMe) return wanted.some(w => num(w) === me)
			const ids = [m.key.participant, m.key.participantAlt, m.key.remoteJid, m.key.remoteJidAlt]
			return ids.some(i => i && wanted.some(w => num(w) === num(i)))
		}

		let picked: string | null = null
		const got = await sock.waitForMessage(jid, {
			timeout: answer.timeout ?? 60_000,
			includeSelf: typed,
			filter: (m: any) => {
				if (!fromOk(m)) return false
				const tap = parseButtonReply(m)
				if (tap) {
					if (!byId.has(tap.id)) return false
					picked = tap.id
					return true
				}

				if (!typed) return false
				const c = normalizeMessageContent(m.message) as any
				const said = norm(c?.conversation || c?.extendedTextMessage?.text || '')
				if (!said) return false
				const n = /^\d+$/.test(said) ? parseInt(said, 10) : 0
				const hit =
					(n >= 1 && n <= choices.length ? choices[n - 1] : undefined) ||
					choices.find(c2 => norm(c2.label) === said || norm(c2.id) === said)
				if (!hit) return false
				picked = hit.id
				return true
			}
		})
		return { id: got ? picked : null, message: sent }
	}

	/** Yes / No question. Resolves true, false, or null when nobody answered in time. */
	const sendConfirm = async (
		jid: string,
		opts: Omit<SendButtonsOptions, 'buttons'> & { yes?: string; no?: string },
		answer: { from?: string | string[]; timeout?: number; typed?: boolean } = {}
	) => {
		const { yes, no, ...rest } = opts
		const r = await askButtons(
			jid,
			{
				...rest,
				buttons: [
					{ text: yes || '✅ Yes', id: 'yes' },
					{ text: no || '❌ No', id: 'no' }
				]
			},
			answer
		)
		return r.id === 'yes' ? true : r.id === 'no' ? false : null
	}

	return { sendButtons, sendList, askButtons, sendConfirm }
}
