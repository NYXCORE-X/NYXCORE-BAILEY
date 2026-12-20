/**
 * View-once TEXT. WhatsApp is rolling out text that can be opened once (long-press the send button, "View once").
 *
 *   await sock.sendViewOnceText(jid, 'the code is 4821')
 *   await sock.sendViewOnceText(jid, 'secret', { quoted: msg, wrap: false })   // flag only, no wrapper
 *   getViewOnceText(message)   ->  the text of an incoming view-once text, or null
 *
 * The message is an extendedTextMessage with its viewOnce flag set, wrapped in viewOnceMessage like view-once
 * photos and videos. `wrap: false` sends the flag without the wrapper, in case a WhatsApp version wants it that way.
 *
 * EXPERIMENTAL: the feature is still reaching phones (beta first). A phone without it shows the text like a
 * normal message, so do not rely on this for anything that must stay private.
 */
import { generateMessageIDV2 } from '../../Utils/generics'
import { generateWAMessageFromContent } from '../../Utils/messages'
import type { AnySock } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SendViewOnceTextOptions {
	quoted?: any
	/** wrap in viewOnceMessage like view-once media (default true) */
	wrap?: boolean
	mentions?: string[]
}

/** The text of an incoming view-once text message, or null when it is not one. */
export const getViewOnceText = (message: any): string | null => {
	const m = message?.message ?? message
	if (!m) return null
	const wrapped = m.viewOnceMessage?.message ?? m.viewOnceMessageV2?.message ?? m.viewOnceMessageV2Extension?.message
	const ext = wrapped?.extendedTextMessage ?? m.extendedTextMessage
	if (!ext?.text) return null
	// a flagged text, or any text inside the view-once wrapper
	return ext.viewOnce || wrapped?.extendedTextMessage ? ext.text : null
}

export const makeViewOnceText = (sock: AnySock) => {
	const sendViewOnceText = async (jid: string, text: string, opts: SendViewOnceTextOptions = {}) => {
		if (!text || !String(text).trim()) throw new Error('Give the text to send.')
		if (String(text).length > 4096) throw new Error('A view-once text holds at most 4096 characters.')
		const wrap = opts.wrap !== false
		const extendedTextMessage = {
			text: String(text),
			viewOnce: true,
			...(opts.mentions?.length ? { contextInfo: { mentionedJid: opts.mentions } } : {})
		}
		const content = wrap
			? {
					viewOnceMessage: {
						message: {
							messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
							extendedTextMessage
						}
					}
				}
			: { extendedTextMessage }
		const me = sock.authState?.creds?.me?.id
		const msg = generateWAMessageFromContent(
			jid,
			content as any,
			{
				userJid: me,
				messageId: generateMessageIDV2(me),
				quoted: opts.quoted
			} as any
		)
		await sock.relayMessage(jid, msg.message!, { messageId: msg.key.id! })
		return msg
	}

	return { sendViewOnceText }
}
