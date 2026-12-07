/**
 * Payment requests ("please pay me 5,000 NGN"). WhatsApp only shows these in countries where payments exist.
 */
import { proto } from '../../../WAProto/index.js'
import { generateMessageIDV2 } from '../../Utils/generics'
import { generateWAMessageFromContent } from '../../Utils/messages'
import { jidNormalizedUser } from '../../WABinary'
import type { AnySock } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface PaymentRequestOptions {
	/** amount in normal units, e.g. 5000 or 12.5 */
	amount: number
	/** 3 letter ISO currency code, e.g. NGN, USD */
	currency: string
	/** who is asked to pay (defaults to the chat you send in, for a private chat) */
	from?: string
	note?: string
	/** hours until the request expires (default 24) */
	expiresInHours?: number
	quoted?: any
}

export const makePayments = (sock: AnySock) => {
	const requestPayment = async (jid: string, o: PaymentRequestOptions) => {
		const amount = Number(o?.amount)
		if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter an amount above zero.')
		const currency = String(o?.currency || '')
			.trim()
			.toUpperCase()
		if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Use a 3 letter currency code like NGN or USD.')
		const requestFrom = jidNormalizedUser(o.from || jid)
		if (requestFrom.endsWith('@g.us')) throw new Error('Say who should pay: reply to them or give their number.')
		const me = sock.authState.creds.me
		const full = generateWAMessageFromContent(
			jid,
			proto.Message.create({
				requestPaymentMessage: {
					currencyCodeIso4217: currency,
					amount1000: Math.round(amount * 1000) as any,
					requestFrom,
					expiryTimestamp: (Math.floor(Date.now() / 1000) + Math.round((o.expiresInHours ?? 24) * 3600)) as any,
					noteMessage: o.note ? proto.Message.create({ extendedTextMessage: { text: o.note } }) : undefined
				}
			}),
			{ userJid: me.id, quoted: o.quoted, messageId: generateMessageIDV2(me.id) }
		)
		await sock.relayMessage(jid, full.message!, { messageId: full.key.id! })
		return full
	}

	return { requestPayment }
}
