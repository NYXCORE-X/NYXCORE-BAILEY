/* eslint-disable max-depth */
import { Boom } from '@hapi/boom'
import { randomBytes } from 'crypto'
import { proto } from '../../WAProto/index.js'
import type {
	AuthenticationCreds,
	BaileysEventEmitter,
	CacheStore,
	Chat,
	GroupMetadata,
	GroupParticipant,
	LIDMapping,
	ParticipantAction,
	RequestJoinAction,
	RequestJoinMethod,
	SignalKeyStoreWithTransaction,
	SignalRepositoryWithLIDStore,
	SocketConfig,
	WAMessage,
	WAMessageKey
} from '../Types'
import { WAMessageStubType } from '../Types'
import { getContentType, normalizeMessageContent } from '../Utils/messages'
import {
	areJidsSameUser,
	isHostedLidUser,
	isHostedPnUser,
	isJidBroadcast,
	isJidStatusBroadcast,
	isLidUser,
	jidDecode,
	jidEncode,
	jidNormalizedUser
} from '../WABinary'
import { aesDecryptGCM, aesEncryptGCM, hmacSign, sha256 } from './crypto'
import { getKeyAuthor, toNumber } from './generics'
import { downloadAndProcessHistorySyncNotification } from './history'
import type { ILogger } from './logger'
import type { SecretStore } from './secret-store'
import { buildMergedTcTokenIndexWrite, resolveTcTokenJid } from './tc-token-utils'

type ProcessMessageContext = {
	shouldProcessHistoryMsg: boolean
	placeholderResendCache?: CacheStore
	creds: AuthenticationCreds
	keyStore: SignalKeyStoreWithTransaction
	ev: BaileysEventEmitter
	logger?: ILogger
	options: RequestInit
	signalRepository: SignalRepositoryWithLIDStore
	getMessage: SocketConfig['getMessage']
	secretStore?: SecretStore
}

const REAL_MSG_STUB_TYPES = new Set([
	WAMessageStubType.CALL_MISSED_GROUP_VIDEO,
	WAMessageStubType.CALL_MISSED_GROUP_VOICE,
	WAMessageStubType.CALL_MISSED_VIDEO,
	WAMessageStubType.CALL_MISSED_VOICE
])

const REAL_MSG_REQ_ME_STUB_TYPES = new Set([WAMessageStubType.GROUP_PARTICIPANT_ADD])

async function storeTcTokensFromHistorySync(
	chats: Chat[],
	signalRepository: SignalRepositoryWithLIDStore,
	keyStore: SignalKeyStoreWithTransaction,
	logger?: ILogger
) {
	const getLIDForPN = signalRepository.lidMapping.getLIDForPN.bind(signalRepository.lidMapping)

	const candidates: { storageJid: string; token: Buffer; ts: number; senderTs?: number }[] = []
	for (const chat of chats) {
		const ts = chat.tcTokenTimestamp ? toNumber(chat.tcTokenTimestamp) : 0
		if (chat.tcToken?.length && ts > 0) {
			const jid = jidNormalizedUser(chat.id!)
			const storageJid = await resolveTcTokenJid(jid, getLIDForPN)
			candidates.push({
				storageJid,
				token: Buffer.from(chat.tcToken),
				ts,
				senderTs: chat.tcTokenSenderTimestamp ? toNumber(chat.tcTokenSenderTimestamp) : undefined
			})
		}
	}

	if (!candidates.length) {
		return
	}

	const jids = candidates.map(c => c.storageJid)
	const existing = await keyStore.get('tctoken', jids)
	const entries: Record<string, { token: Buffer; timestamp?: string; senderTimestamp?: number }> = {}

	for (const c of candidates) {
		const existingEntry = existing[c.storageJid]
		const existingTs = existingEntry?.timestamp ? Number(existingEntry.timestamp) : 0
		if (existingTs > 0 && existingTs >= c.ts) {
			continue
		}

		entries[c.storageJid] = {
			...existingEntry,
			token: c.token,
			timestamp: String(c.ts),
			...(c.senderTs !== undefined ? { senderTimestamp: c.senderTs } : {})
		}
	}

	if (Object.keys(entries).length) {
		logger?.debug({ count: Object.keys(entries).length }, 'storing tctokens from history sync')
		try {
			// Include updated __index so cross-session pruning picks these JIDs up.
			const indexWrite = await buildMergedTcTokenIndexWrite(keyStore, Object.keys(entries))
			await keyStore.set({ tctoken: { ...entries, ...indexWrite } })
		} catch (err) {
			logger?.warn({ err }, 'failed to store tctokens from history sync')
		}
	}
}

/** Cleans a received message to further processing */
export const cleanMessage = (message: WAMessage, meId: string, meLid: string) => {
	// ensure remoteJid and participant doesn't have device or agent in it
	if (isHostedPnUser(message.key.remoteJid!) || isHostedLidUser(message.key.remoteJid!)) {
		message.key.remoteJid = jidEncode(
			jidDecode(message.key?.remoteJid!)?.user!,
			isHostedPnUser(message.key.remoteJid!) ? 's.whatsapp.net' : 'lid'
		)
	} else {
		message.key.remoteJid = jidNormalizedUser(message.key.remoteJid!)
	}

	if (isHostedPnUser(message.key.participant!) || isHostedLidUser(message.key.participant!)) {
		message.key.participant = jidEncode(
			jidDecode(message.key.participant!)?.user!,
			isHostedPnUser(message.key.participant!) ? 's.whatsapp.net' : 'lid'
		)
	} else {
		message.key.participant = jidNormalizedUser(message.key.participant!)
	}

	const content = normalizeMessageContent(message.message)
	// if the message has a reaction, ensure fromMe & remoteJid are from our perspective
	if (content?.reactionMessage) {
		normaliseKey(content.reactionMessage.key!)
	}

	if (content?.pollUpdateMessage) {
		normaliseKey(content.pollUpdateMessage.pollCreationMessageKey!)
	}

	function normaliseKey(msgKey: WAMessageKey) {
		// if the reaction is from another user
		// we've to correctly map the key to this user's perspective
		if (!message.key.fromMe) {
			// if the sender believed the message being reacted to is not from them
			// we've to correct the key to be from them, or some other participant
			msgKey.fromMe = !msgKey.fromMe
				? areJidsSameUser(msgKey.participant || msgKey.remoteJid!, meId) ||
					areJidsSameUser(msgKey.participant || msgKey.remoteJid!, meLid)
				: // if the message being reacted to, was from them
					// fromMe automatically becomes false
					false
			// set the remoteJid to being the same as the chat the message came from
			// TODO: investigate inconsistencies
			msgKey.remoteJid = message.key.remoteJid
			// set participant of the message
			msgKey.participant = msgKey.participant || message.key.participant
		}
	}
}

// TODO: target:audit AUDIT THIS FUNCTION AGAIN
export const isRealMessage = (message: WAMessage) => {
	const normalizedContent = normalizeMessageContent(message.message)
	const hasSomeContent = !!getContentType(normalizedContent)
	return (
		(!!normalizedContent ||
			REAL_MSG_STUB_TYPES.has(message.messageStubType!) ||
			REAL_MSG_REQ_ME_STUB_TYPES.has(message.messageStubType!)) &&
		hasSomeContent &&
		!normalizedContent?.protocolMessage &&
		!normalizedContent?.reactionMessage &&
		!normalizedContent?.pollUpdateMessage
	)
}

export const shouldIncrementChatUnread = (message: WAMessage) => !message.key.fromMe && !message.messageStubType

/**
 * Get the ID of the chat from the given key.
 * Typically -- that'll be the remoteJid, but for broadcasts, it'll be the participant
 */
export const getChatId = ({ remoteJid, participant, fromMe }: WAMessageKey): string => {
	if (!remoteJid) {
		throw new Boom('Cannot derive chat id: message key is missing remoteJid', {
			data: { remoteJid, participant, fromMe }
		})
	}

	if (isJidBroadcast(remoteJid) && !isJidStatusBroadcast(remoteJid) && !fromMe) {
		if (!participant) {
			throw new Boom('Cannot derive chat id: broadcast message key is missing participant', {
				data: { remoteJid, fromMe }
			})
		}

		return participant
	}

	return remoteJid
}

type PollContext = {
	/** normalised jid of the person that created the poll */
	pollCreatorJid: string
	/** ID of the poll creation message */
	pollMsgId: string
	/** poll creation message enc key */
	pollEncKey: Uint8Array
	/** jid of the person that voted */
	voterJid: string
}

type EventContext = {
	/** normalised jid of the person that created the event */
	eventCreatorJid: string
	/** ID of the event creation message */
	eventMsgId: string
	/** event creation message enc key */
	eventEncKey: Uint8Array
	/** jid of the person that responded */
	responderJid: string
}

/**
 * Decrypt a poll vote
 * @param vote encrypted vote
 * @param ctx additional info about the poll required for decryption
 * @returns list of SHA256 options
 */
export function decryptPollVote(
	{ encPayload, encIv }: proto.Message.IPollEncValue,
	{ pollCreatorJid, pollMsgId, pollEncKey, voterJid }: PollContext
) {
	const sign = Buffer.concat([
		toBinary(pollMsgId),
		toBinary(pollCreatorJid),
		toBinary(voterJid),
		toBinary('Poll Vote'),
		new Uint8Array([1])
	])

	const key0 = hmacSign(pollEncKey, new Uint8Array(32), 'sha256')
	const decKey = hmacSign(sign, key0, 'sha256')
	const aad = toBinary(`${pollMsgId}\u0000${voterJid}`)

	const decrypted = aesDecryptGCM(encPayload!, decKey, encIv!, aad)
	return proto.Message.PollVoteMessage.decode(decrypted)

	function toBinary(txt: string) {
		return Buffer.from(txt)
	}
}

/**
 * Encrypt a poll vote (the opposite of decryptPollVote), so an account can vote in a poll.
 * @param selectedOptions SHA256 hashes of the chosen option names
 * @param ctx additional info about the poll
 */
export function encryptPollVote(
	selectedOptions: Uint8Array[],
	{ pollCreatorJid, pollMsgId, pollEncKey, voterJid }: PollContext
): { encPayload: Uint8Array; encIv: Uint8Array } {
	const sign = Buffer.concat([
		Buffer.from(pollMsgId),
		Buffer.from(pollCreatorJid),
		Buffer.from(voterJid),
		Buffer.from('Poll Vote'),
		new Uint8Array([1])
	])
	const key0 = hmacSign(pollEncKey, new Uint8Array(32), 'sha256')
	const encKey = hmacSign(sign, key0, 'sha256')
	const aad = Buffer.from(`${pollMsgId}\u0000${voterJid}`)
	const encIv = randomBytes(12)
	const payload = proto.Message.PollVoteMessage.encode({ selectedOptions }).finish()
	return { encPayload: aesEncryptGCM(payload, encKey, encIv, aad), encIv }
}

/**
 * Decrypt an event response
 * @param response encrypted event response
 * @param ctx additional info about the event required for decryption
 * @returns event response message
 */
export function decryptEventResponse(
	{ encPayload, encIv }: proto.Message.IPollEncValue,
	{ eventCreatorJid, eventMsgId, eventEncKey, responderJid }: EventContext
) {
	const sign = Buffer.concat([
		toBinary(eventMsgId),
		toBinary(eventCreatorJid),
		toBinary(responderJid),
		toBinary('Event Response'),
		new Uint8Array([1])
	])

	const key0 = hmacSign(eventEncKey, new Uint8Array(32), 'sha256')
	const decKey = hmacSign(sign, key0, 'sha256')
	const aad = toBinary(`${eventMsgId}\u0000${responderJid}`)

	const decrypted = aesDecryptGCM(encPayload!, decKey, encIv!, aad)
	return proto.Message.EventResponseMessage.decode(decrypted)

	function toBinary(txt: string) {
		return Buffer.from(txt)
	}
}

/**
 * Encrypt an answer to an event (the opposite of decryptEventResponse)
 * @param response the answer
 * @param ctx additional info about the event
 */
export function encryptEventResponse(
	response: proto.Message.IEventResponseMessage,
	{ eventCreatorJid, eventMsgId, eventEncKey, responderJid }: EventContext
): { encPayload: Uint8Array; encIv: Uint8Array } {
	const sign = Buffer.concat([
		Buffer.from(eventMsgId),
		Buffer.from(eventCreatorJid),
		Buffer.from(responderJid),
		Buffer.from('Event Response'),
		new Uint8Array([1])
	])
	const key0 = hmacSign(eventEncKey, new Uint8Array(32), 'sha256')
	const encKey = hmacSign(sign, key0, 'sha256')
	const aad = Buffer.from(`${eventMsgId}\u0000${responderJid}`)
	const encIv = randomBytes(12)
	const payload = proto.Message.EventResponseMessage.encode(response).finish()
	return { encPayload: aesEncryptGCM(payload, encKey, encIv, aad), encIv }
}

type SecretEditContext = {
	/** ID of the ORIGINAL message that was edited */
	origMsgId: string
	/** the original message's messageSecret */
	origSecret: Uint8Array
	/** jid the original author may be signed under (try phone and LID forms) */
	origSender: string
	/** jid of the person who edited */
	modSender: string
}

/**
 * Decrypt an edit sent by the normal WhatsApp app (secretEncryptedMessage / MESSAGE_EDIT).
 * Same key scheme as poll votes, with the use-case string 'Message Edit'.
 * Throws if the ids or secret are wrong.
 */
export function decryptSecretEdit(
	{ encPayload, encIv }: proto.Message.ISecretEncryptedMessage,
	{ origMsgId, origSecret, origSender, modSender }: SecretEditContext
) {
	const sign = Buffer.concat([
		Buffer.from(origMsgId),
		Buffer.from(origSender),
		Buffer.from(modSender),
		Buffer.from('Message Edit'),
		new Uint8Array([1])
	])
	const key0 = hmacSign(origSecret, new Uint8Array(32), 'sha256')
	const decKey = hmacSign(sign, key0, 'sha256')
	const aad = Buffer.from(`${origMsgId}\u0000${modSender}`)
	const decrypted = aesDecryptGCM(encPayload!, decKey, encIv!, aad)
	return proto.Message.decode(decrypted)
}

const processMessage = async (
	message: WAMessage,
	{
		shouldProcessHistoryMsg,
		placeholderResendCache,
		ev,
		creds,
		signalRepository,
		keyStore,
		logger,
		options,
		getMessage,
		secretStore
	}: ProcessMessageContext
) => {
	const meId = creds.me!.id
	const { accountSettings } = creds

	// every spelling (phone / LID) of a jid, because WhatsApp signs with either one
	const jidForms = async (j: string) => {
		const out = new Set<string>([jidNormalizedUser(j)])
		try {
			if (isLidUser(j)) {
				const pn = await signalRepository.lidMapping.getPNForLID(j)
				if (pn) out.add(jidNormalizedUser(pn))
			} else {
				const lid = await signalRepository.lidMapping.getLIDForPN(j)
				if (lid) out.add(jidNormalizedUser(lid))
			}
		} catch {}

		return [...out]
	}

	/** the secret of a message: from getMessage, else from the secret store */
	const secretFor = async (key: proto.IMessageKey) => {
		let s: Uint8Array | null | undefined
		try {
			const m = await getMessage(key)
			s = m?.messageContextInfo?.messageSecret || m?.deviceSentMessage?.message?.messageContextInfo?.messageSecret
		} catch {}

		return s?.length ? s : secretStore?.getSecret(key.id)
	}

	/** all jids that may stand for a message's author */
	const authorForms = async (key: proto.IMessageKey, extra: (string | null | undefined)[] = []) => {
		const meIdNormalised = jidNormalizedUser(meId)
		const raw = [
			key.fromMe ? meIdNormalised : key.participant || key.remoteJid,
			key.fromMe ? jidNormalizedUser(creds.me?.lid || '') : undefined,
			...extra
		]
		const out = new Set<string>()
		for (const r of raw) {
			if (!r) continue
			for (const f of await jidForms(r)) out.add(f)
		}

		return [...out].filter(Boolean)
	}

	const chat: Partial<Chat> = { id: jidNormalizedUser(getChatId(message.key)) }
	const isRealMsg = isRealMessage(message)

	if (isRealMsg) {
		chat.messages = [{ message }]
		chat.conversationTimestamp = toNumber(message.messageTimestamp)
		// only increment unread count if not CIPHERTEXT and from another person
		if (shouldIncrementChatUnread(message)) {
			chat.unreadCount = (chat.unreadCount || 0) + 1
		}
	}

	const content = normalizeMessageContent(message.message)

	// unarchive chat if it's a real message, or someone reacted to our message
	// and we've the unarchive chats setting on
	if ((isRealMsg || content?.reactionMessage?.key?.fromMe) && accountSettings?.unarchiveChats) {
		chat.archived = false
		chat.readOnly = false
	}

	const protocolMsg = content?.protocolMessage
	if (protocolMsg) {
		// Mirror whatsmeow's `handleProtocolMessage` guard, but applied only to
		// the protocol message types that originate from our own device — an
		// attacker could otherwise spoof any of these to manipulate local state.
		//
		// Self-only types (drop if `!fromMe`):
		//   - HISTORY_SYNC_NOTIFICATION                 (our phone driving history sync)
		//   - APP_STATE_SYNC_KEY_SHARE                  (key share between our devices)
		//   - LID_MIGRATION_MAPPING_SYNC                (server-initiated via our phone)
		//   - PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE (response from our phone to our PDO request)
		//
		// Cross-user types (must NOT be dropped — legitimately arrive from others):
		//   - REVOKE
		//   - MESSAGE_EDIT
		//   - EPHEMERAL_SETTING
		//   - GROUP_MEMBER_LABEL_CHANGE
		//
		// See https://github.com/tulir/whatsmeow/blob/8d3700152a/message.go#L842-L845
		// for the reference architecture — whatsmeow's `handleProtocolMessage`
		// only contains self-only types because edits are unwrapped from
		// `EditedMessage` BEFORE this dispatch and revokes aren't routed here.
		const SELF_ONLY_TYPES = new Set<proto.Message.ProtocolMessage.Type>([
			proto.Message.ProtocolMessage.Type.HISTORY_SYNC_NOTIFICATION,
			proto.Message.ProtocolMessage.Type.APP_STATE_SYNC_KEY_SHARE,
			proto.Message.ProtocolMessage.Type.LID_MIGRATION_MAPPING_SYNC,
			proto.Message.ProtocolMessage.Type.PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE
		])
		if (
			protocolMsg.type !== null &&
			protocolMsg.type !== undefined &&
			SELF_ONLY_TYPES.has(protocolMsg.type) &&
			!message.key.fromMe
		) {
			logger?.warn(
				{ msgId: message.key.id, type: protocolMsg.type, from: message.key.participant || message.key.remoteJid },
				'dropping spoofed self-only protocolMessage from non-self origin'
			)
			return
		}

		switch (protocolMsg.type) {
			case proto.Message.ProtocolMessage.Type.HISTORY_SYNC_NOTIFICATION:
				const histNotification = protocolMsg.historySyncNotification!
				const process = shouldProcessHistoryMsg
				const isLatest = !creds.processedHistoryMessages?.length

				logger?.info(
					{
						histNotification,
						process,
						id: message.key.id,
						isLatest
					},
					'got history notification'
				)

				if (process) {
					// TODO: investigate
					if (histNotification.syncType !== proto.HistorySync.HistorySyncType.ON_DEMAND) {
						ev.emit('creds.update', {
							processedHistoryMessages: [
								...(creds.processedHistoryMessages || []),
								{ key: message.key, messageTimestamp: message.messageTimestamp }
							]
						})
					}

					const data = await downloadAndProcessHistorySyncNotification(histNotification, options, logger)

					if (data.lidPnMappings?.length) {
						logger?.debug({ count: data.lidPnMappings.length }, 'processing LID-PN mappings from history sync')
						await signalRepository.lidMapping
							.storeLIDPNMappings(data.lidPnMappings)
							.catch(err => logger?.warn({ err }, 'failed to store LID-PN mappings from history sync'))
					}

					await storeTcTokensFromHistorySync(data.chats, signalRepository, keyStore, logger)

					ev.emit('messaging-history.set', {
						...data,
						isLatest: histNotification.syncType !== proto.HistorySync.HistorySyncType.ON_DEMAND ? isLatest : undefined,
						chunkOrder: histNotification.chunkOrder,
						peerDataRequestSessionId: histNotification.peerDataRequestSessionId
					})
				}

				break
			case proto.Message.ProtocolMessage.Type.APP_STATE_SYNC_KEY_SHARE:
				const keys = protocolMsg.appStateSyncKeyShare!.keys
				if (keys?.length) {
					let newAppStateSyncKeyId = ''
					await keyStore.transaction(async () => {
						const newKeys: string[] = []
						for (const { keyData, keyId } of keys) {
							const strKeyId = Buffer.from(keyId!.keyId!).toString('base64')
							newKeys.push(strKeyId)

							await keyStore.set({ 'app-state-sync-key': { [strKeyId]: keyData! } })

							newAppStateSyncKeyId = strKeyId
						}

						logger?.info({ newAppStateSyncKeyId, newKeys }, 'injecting new app state sync keys')
					}, meId)

					ev.emit('creds.update', { myAppStateKeyId: newAppStateSyncKeyId })
				} else {
					logger?.info({ protocolMsg }, 'recv app state sync with 0 keys')
				}

				break
			case proto.Message.ProtocolMessage.Type.REVOKE:
				ev.emit('messages.update', [
					{
						key: {
							...message.key,
							id: protocolMsg.key!.id
						},
						update: { message: null, messageStubType: WAMessageStubType.REVOKE, key: message.key }
					}
				])
				break
			case proto.Message.ProtocolMessage.Type.EPHEMERAL_SETTING:
				Object.assign(chat, {
					ephemeralSettingTimestamp: toNumber(message.messageTimestamp),
					ephemeralExpiration: protocolMsg.ephemeralExpiration || null
				})
				break
			case proto.Message.ProtocolMessage.Type.PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE:
				const response = protocolMsg.peerDataOperationRequestResponseMessage!
				if (response) {
					// TODO: IMPLEMENT HISTORY SYNC ETC (sticker uploads etc.).
					const peerDataOperationResult = response.peerDataOperationResult || []
					for (const result of peerDataOperationResult) {
						const retryResponse = result?.placeholderMessageResendResponse

						if (!retryResponse?.webMessageInfoBytes) {
							continue
						}

						try {
							const webMessageInfo = proto.WebMessageInfo.decode(retryResponse.webMessageInfoBytes)
							const msgId = webMessageInfo.key?.id
							// Retrieve cached original message data (preserves LID details,
							// timestamps, etc. that the phone may omit in its PDO response)
							const cachedData = msgId ? await placeholderResendCache?.get<Partial<WAMessage> | true>(msgId) : undefined

							if (msgId) {
								await placeholderResendCache?.del(msgId)
							}

							let finalMsg: WAMessage

							if (cachedData && typeof cachedData === 'object') {
								// Apply decoded message content onto cached metadata (preserves LID etc.)
								cachedData.message = webMessageInfo.message

								if (webMessageInfo.messageTimestamp) {
									cachedData.messageTimestamp = webMessageInfo.messageTimestamp
								}

								finalMsg = cachedData as WAMessage
							} else {
								finalMsg = webMessageInfo as WAMessage
							}

							logger?.debug({ msgId, requestId: response.stanzaId }, 'received placeholder resend')

							ev.emit('messages.upsert', {
								messages: [finalMsg],
								type: 'notify',
								requestId: response.stanzaId!
							})
						} catch (err) {
							logger?.warn({ err, stanzaId: response.stanzaId }, 'failed to decode placeholder resend response')
						}
					}
				}

				break
			case proto.Message.ProtocolMessage.Type.MESSAGE_EDIT:
				ev.emit('messages.update', [
					{
						// flip the sender / fromMe properties because they're in the perspective of the sender
						key: { ...message.key, id: protocolMsg.key?.id },
						update: {
							message: {
								editedMessage: {
									message: protocolMsg.editedMessage
								}
							},
							messageTimestamp: protocolMsg.timestampMs
								? Math.floor(toNumber(protocolMsg.timestampMs) / 1000)
								: message.messageTimestamp
						}
					}
				])
				break
			case proto.Message.ProtocolMessage.Type.GROUP_MEMBER_LABEL_CHANGE:
				const labelAssociationMsg = protocolMsg.memberLabel
				if (labelAssociationMsg?.label) {
					ev.emit('group.member-tag.update', {
						groupId: chat.id!,
						label: labelAssociationMsg.label,
						participant: message.key.participant!,
						participantAlt: message.key.participantAlt!,
						messageTimestamp: Number(message.messageTimestamp)
					})
				}

				break
			case proto.Message.ProtocolMessage.Type.LID_MIGRATION_MAPPING_SYNC:
				const encodedPayload = protocolMsg.lidMigrationMappingSyncMessage?.encodedMappingPayload!
				const { pnToLidMappings, chatDbMigrationTimestamp } =
					proto.LIDMigrationMappingSyncPayload.decode(encodedPayload)
				logger?.debug({ pnToLidMappings, chatDbMigrationTimestamp }, 'got lid mappings and chat db migration timestamp')
				const pairs = []
				for (const { pn, latestLid, assignedLid } of pnToLidMappings) {
					const lid = latestLid || assignedLid
					pairs.push({ lid: `${lid}@lid`, pn: `${pn}@s.whatsapp.net` })
				}

				await signalRepository.lidMapping.storeLIDPNMappings(pairs)
				if (pairs.length) {
					for (const { pn, lid } of pairs) {
						await signalRepository.migrateSession(pn, lid)
					}
				}
		}
	} else if (content?.reactionMessage) {
		const reaction: proto.IReaction = {
			...content.reactionMessage,
			key: message.key
		}
		ev.emit('messages.reaction', [
			{
				reaction,
				key: content.reactionMessage?.key!
			}
		])
	} else if (content?.encEventResponseMessage) {
		const encEventResponse = content.encEventResponseMessage
		const creationMsgKey = encEventResponse.eventCreationMessageKey!

		// we need to fetch the event creation message to get the event enc key
		let eventMsg = await getMessage(creationMsgKey)
		if (!eventMsg?.messageContextInfo?.messageSecret) {
			const sec = secretStore?.getSecret(creationMsgKey.id)
			if (sec) eventMsg = { ...(eventMsg || {}), messageContextInfo: { messageSecret: sec } }
		}

		if (eventMsg) {
			try {
				const meIdNormalised = jidNormalizedUser(meId)

				// all jids need to be PN
				const eventCreatorKey = creationMsgKey.participant || creationMsgKey.remoteJid!
				const eventCreatorPn = isLidUser(eventCreatorKey)
					? await signalRepository.lidMapping.getPNForLID(eventCreatorKey)
					: eventCreatorKey
				const eventCreatorJid = getKeyAuthor(
					{ remoteJid: jidNormalizedUser(eventCreatorPn!), fromMe: meIdNormalised === eventCreatorPn },
					meIdNormalised
				)

				const responderJid = getKeyAuthor(message.key, meIdNormalised)
				const eventEncKey = eventMsg?.messageContextInfo?.messageSecret

				if (!eventEncKey) {
					logger?.warn({ creationMsgKey }, 'event response: missing messageSecret for decryption')
				} else {
					const responseMsg = decryptEventResponse(encEventResponse, {
						eventEncKey,
						eventCreatorJid,
						eventMsgId: creationMsgKey.id!,
						responderJid
					})

					const eventResponse = {
						eventResponseMessageKey: message.key,
						senderTimestampMs: responseMsg.timestampMs!,
						response: responseMsg
					}

					ev.emit('messages.update', [
						{
							key: creationMsgKey,
							update: {
								eventResponses: [eventResponse]
							}
						}
					])
				}
			} catch (err) {
				logger?.warn({ err, creationMsgKey }, 'failed to decrypt event response')
			}
		} else {
			logger?.warn({ creationMsgKey }, 'event creation message not found, cannot decrypt response')
		}
	} else if (
		content?.secretEncryptedMessage &&
		content.secretEncryptedMessage.secretEncType === proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT
	) {
		// Edits from the real WhatsApp app arrive encrypted. Decrypt with the original message's secret
		// (needs getMessage to return the original) and surface them like any other edit.
		const sec = content.secretEncryptedMessage
		const targetKey = sec.targetMessageKey!
		const origSecret = await secretFor(targetKey)
		if (!origSecret) {
			logger?.warn({ targetKey }, 'edit: secret of the original message not available, cannot decrypt')
		} else {
			const creators = await authorForms(targetKey)
			const editors = await authorForms(message.key, [message.key.participantAlt, message.key.remoteJidAlt])
			let done = false
			for (const origSender of creators) {
				for (const modSender of editors) {
					if (done) break
					try {
						const decoded = decryptSecretEdit(sec, {
							origMsgId: targetKey.id!,
							origSecret,
							origSender,
							modSender
						})
						const edited = decoded.protocolMessage?.editedMessage || decoded.editedMessage?.message || decoded
						const ts = toNumber(message.messageTimestamp)
						ev.emit('messages.update', [
							{
								key: targetKey,
								update: {
									message: {
										editedMessage: { message: edited }
									},
									messageTimestamp: ts
								}
							}
						])
						const inner = normalizeMessageContent(edited)
						ev.emit('messages.edit', [
							{
								key: targetKey,
								editor: modSender,
								message: edited,
								text:
									inner?.conversation ||
									inner?.extendedTextMessage?.text ||
									inner?.imageMessage?.caption ||
									inner?.videoMessage?.caption ||
									undefined,
								timestamp: ts
							}
						])
						done = true
					} catch {
						// wrong id spelling — try the next combination
					}
				}
			}

			if (!done) {
				logger?.warn({ targetKey }, 'edit: could not decrypt (id/secret mismatch)')
			}
		}
	} else if (content?.pollUpdateMessage) {
		const pu = content.pollUpdateMessage
		const creationMsgKey = pu.pollCreationMessageKey!
		const pollEncKey = await secretFor(creationMsgKey)
		if (!pollEncKey || !pu.vote) {
			logger?.warn({ creationMsgKey }, 'poll vote: poll secret not available, cannot decrypt')
		} else {
			const creators = await authorForms(creationMsgKey)
			const voters = await authorForms(message.key, [message.key.participantAlt, message.key.remoteJidAlt])
			let done = false
			for (const pollCreatorJid of creators) {
				for (const voterJid of voters) {
					if (done) break
					try {
						const voteMsg = decryptPollVote(pu.vote, {
							pollEncKey,
							pollCreatorJid,
							pollMsgId: creationMsgKey.id!,
							voterJid
						})
						const ts = pu.senderTimestampMs ? toNumber(pu.senderTimestampMs) : Date.now()
						ev.emit('messages.update', [
							{
								key: creationMsgKey,
								update: {
									pollUpdates: [{ pollUpdateMessageKey: message.key, vote: voteMsg, senderTimestampMs: ts }]
								}
							}
						])
						const hashes = (voteMsg.selectedOptions || []).map(h => new Uint8Array(h))
						const names = secretStore?.get(creationMsgKey.id)?.p || []
						const byHash = new Map(names.map(n => [Buffer.from(sha256(Buffer.from(n))).toString('hex'), n]))
						ev.emit('poll.vote', [
							{
								pollKey: creationMsgKey,
								voter: voterJid,
								voterIds: voters,
								options: hashes.map(h => byHash.get(Buffer.from(h).toString('hex')) || Buffer.from(h).toString('hex')),
								hashes,
								timestamp: ts,
								voteKey: message.key
							}
						])
						done = true
					} catch {
						// try the next phone/LID spelling
					}
				}
			}

			if (!done) {
				logger?.warn({ creationMsgKey }, 'poll vote: could not decrypt (id/secret mismatch)')
			}
		}
	} else if (message.messageStubType) {
		const jid = message.key?.remoteJid!
		//let actor = whatsappID (message.participant)
		let participants: GroupParticipant[]
		const emitParticipantsUpdate = (action: ParticipantAction) =>
			ev.emit('group-participants.update', {
				id: jid,
				author: message.key.participant!,
				authorPn: message.key.participantAlt!,
				authorUsername: message.key.participantUsername!,
				participants,
				action
			})
		const emitGroupUpdate = (update: Partial<GroupMetadata>) => {
			ev.emit('groups.update', [
				{
					id: jid,
					...update,
					author: message.key.participant ?? undefined,
					authorPn: message.key.participantAlt,
					authorUsername: message.key.participantUsername
				}
			])
		}

		const emitGroupRequestJoin = (participant: LIDMapping, action: RequestJoinAction, method: RequestJoinMethod) => {
			ev.emit('group.join-request', {
				id: jid,
				author: message.key.participant!,
				authorPn: message.key.participantAlt!,
				authorUsername: message.key.participantUsername!,
				participant: participant.lid,
				participantPn: participant.pn,
				action,
				method: method!
			})
		}

		const participantsIncludesMe = () => participants.find(jid => areJidsSameUser(meId, jid.phoneNumber)) // ADD SUPPORT FOR LID

		switch (message.messageStubType) {
			case WAMessageStubType.GROUP_PARTICIPANT_CHANGE_NUMBER:
				participants = message.messageStubParameters.map((a: any) => JSON.parse(a as string)) || []
				emitParticipantsUpdate('modify')
				break
			case WAMessageStubType.GROUP_PARTICIPANT_LEAVE:
			case WAMessageStubType.GROUP_PARTICIPANT_REMOVE:
				participants = message.messageStubParameters.map((a: any) => JSON.parse(a as string)) || []
				emitParticipantsUpdate('remove')
				// mark the chat read only if you left the group
				if (participantsIncludesMe()) {
					chat.readOnly = true
				}

				break
			case WAMessageStubType.GROUP_PARTICIPANT_ADD:
			case WAMessageStubType.GROUP_PARTICIPANT_INVITE:
			case WAMessageStubType.GROUP_PARTICIPANT_ADD_REQUEST_JOIN:
				participants = message.messageStubParameters.map((a: any) => JSON.parse(a as string)) || []
				if (participantsIncludesMe()) {
					chat.readOnly = false
				}

				emitParticipantsUpdate('add')
				break
			case WAMessageStubType.GROUP_PARTICIPANT_DEMOTE:
				participants = message.messageStubParameters.map((a: any) => JSON.parse(a as string)) || []
				emitParticipantsUpdate('demote')
				break
			case WAMessageStubType.GROUP_PARTICIPANT_PROMOTE:
				participants = message.messageStubParameters.map((a: any) => JSON.parse(a as string)) || []
				emitParticipantsUpdate('promote')
				break
			case WAMessageStubType.GROUP_CHANGE_ANNOUNCE:
				const announceValue = message.messageStubParameters?.[0]
				emitGroupUpdate({ announce: announceValue === 'true' || announceValue === 'on' })
				break
			case WAMessageStubType.GROUP_CHANGE_RESTRICT:
				const restrictValue = message.messageStubParameters?.[0]
				emitGroupUpdate({ restrict: restrictValue === 'true' || restrictValue === 'on' })
				break
			case WAMessageStubType.GROUP_CHANGE_SUBJECT:
				const name = message.messageStubParameters?.[0]
				chat.name = name
				emitGroupUpdate({ subject: name })
				break
			case WAMessageStubType.GROUP_CHANGE_DESCRIPTION:
				const description = message.messageStubParameters?.[0]
				chat.description = description
				emitGroupUpdate({ desc: description })
				break
			case WAMessageStubType.GROUP_CHANGE_INVITE_LINK:
				const code = message.messageStubParameters?.[0]
				emitGroupUpdate({ inviteCode: code })
				break
			case WAMessageStubType.GROUP_MEMBER_ADD_MODE:
				const memberAddValue = message.messageStubParameters?.[0]
				emitGroupUpdate({ memberAddMode: memberAddValue === 'all_member_add' })
				break
			case WAMessageStubType.GROUP_MEMBERSHIP_JOIN_APPROVAL_MODE:
				const approvalMode = message.messageStubParameters?.[0]
				emitGroupUpdate({ joinApprovalMode: approvalMode === 'on' })
				break
			case WAMessageStubType.GROUP_MEMBERSHIP_JOIN_APPROVAL_REQUEST_NON_ADMIN_ADD: // TODO: Add other events
				const participant = JSON.parse(message.messageStubParameters?.[0]) as LIDMapping
				const action = message.messageStubParameters?.[1] as RequestJoinAction
				const method = message.messageStubParameters?.[2] as RequestJoinMethod
				emitGroupRequestJoin(participant, action, method)
				break
		}
	}

	if (Object.keys(chat).length > 1) {
		ev.emit('chats.update', [chat])
	}
}

export default processMessage
