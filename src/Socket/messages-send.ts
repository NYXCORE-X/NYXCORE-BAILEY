import NodeCache from '@cacheable/node-cache'
import { Boom } from '@hapi/boom'
import { randomBytes } from 'crypto'
import { proto } from '../../WAProto/index.js'
import { DEFAULT_CACHE_TTLS, WA_DEFAULT_EPHEMERAL } from '../Defaults'
import {
	type AnyMessageContent,
	type BaileysEventMap,
	type CacheStore,
	DisconnectReason,
	type MediaConnInfo,
	type MessageReceiptType,
	type MessageRelayOptions,
	type MiscMessageGenerationOptions,
	type SocketConfig,
	type WAMediaUpload,
	type WAMessage,
	type WAMessageKey
} from '../Types'
import {
	aggregateMessageKeysNotFromMe,
	assertMediaContent,
	assertMeId,
	bindWaitForEvent,
	decryptMediaRetryData,
	DEF_MEDIA_HOST,
	encodeNewsletterMessage,
	encodeSignedDeviceIdentity,
	encodeWAMessage,
	encryptEventResponse,
	encryptMediaRetryRequest,
	encryptPollVote,
	extractDeviceJids,
	generateMessageIDV2,
	generateParticipantHashV2,
	generateWAMessage,
	generateWAMessageContent,
	generateWAMessageFromContent,
	getStatusCodeForMediaRetry,
	getUrlFromDirectPath,
	getWAUploadToServer,
	MessageRetryManager,
	normalizeMessageContent,
	parseAndInjectE2ESessions,
	sha256,
	unixTimestampSeconds
} from '../Utils'
import { getUrlInfo } from '../Utils/link-preview'
import { makeKeyedMutex, makeMutex } from '../Utils/make-mutex'
import { hasFfmpeg, makeSticker as buildSticker, type StickerOptions, toVoiceNote } from '../Utils/media-helpers'
import { downloadMediaMessage } from '../Utils/messages'
import { getMessageReportingToken, shouldIncludeReportingToken } from '../Utils/reporting-utils'
import {
	buildScheduledMessageMetaNode,
	encryptScheduledMessage,
	getUnschedulableReason,
	type PendingScheduledMessage,
	pendingScheduledMessageCacheKey,
	SCHEDULED_MESSAGE_RETENTION_SECONDS,
	sentScheduledMessageCacheKey
} from '../Utils/scheduled-messages'
import {
	buildMergedTcTokenIndexWrite,
	isTcTokenExpired,
	resolveIssuanceJid,
	resolveTcTokenJid,
	shouldSendNewTcToken,
	storeTcTokensFromIqResult
} from '../Utils/tc-token-utils'
import {
	areJidsSameUser,
	type BinaryNode,
	type BinaryNodeAttributes,
	type FullJid,
	getBinaryNodeChild,
	getBinaryNodeChildren,
	isHostedLidUser,
	isHostedPnUser,
	isJidBot,
	isJidGroup,
	isJidMetaAI,
	isLidUser,
	isPnUser,
	jidDecode,
	jidEncode,
	jidNormalizedUser,
	type JidWithDevice,
	PSA_WID,
	S_WHATSAPP_NET
} from '../WABinary'
import { USyncQuery, USyncUser } from '../WAUSync'
import { makeNewsletterSocket } from './newsletter'

/**
 * WhatsApp only SHOWS a native-flow / buttons message to other people when the stanza carries the
 * <biz> routing node (and, in 1-to-1 chats, the <bot> marker). Without it the message is accepted
 * and only the sender's own devices see it. Built in here so every bot using this library works.
 */
const getButtonNodes = (message: proto.IMessage, jid: string): BinaryNode[] | undefined => {
	const m = normalizeMessageContent(message) || message
	const hasFlow =
		!!m?.interactiveMessage?.nativeFlowMessage ||
		!!m?.interactiveMessage?.carouselMessage?.cards?.some(c => c.nativeFlowMessage)
	const hasButtons = !!m?.buttonsMessage
	if (!hasFlow && !hasButtons) return undefined
	const nodes: BinaryNode[] = [
		{
			tag: 'biz',
			attrs: {},
			content: [
				{
					tag: 'interactive',
					attrs: { type: 'native_flow', v: '1' },
					content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
				}
			]
		}
	]
	if (!/@(g\.us|newsletter|broadcast)$/.test(jid)) {
		nodes.push({ tag: 'bot', attrs: { biz_bot: '1' } })
	}

	return nodes
}

/** the `<meta>` attributes of a poll vote or an event answer, read from the message itself */
const getAddonMetaAttrs = (message: proto.IMessage | null | undefined): BinaryNodeAttributes | undefined => {
	const content = normalizeMessageContent(message)
	if (content?.pollUpdateMessage?.vote) {
		return { polltype: 'vote', content_type: 'add_on' }
	}

	if (content?.encEventResponseMessage) {
		return { event_type: 'response' }
	}

	return undefined
}

/** a `scheduledTimestamp` option in unix seconds, or 0 when it is not a valid time */
const toScheduledSeconds = (value: Date | number) => {
	const seconds = value instanceof Date ? Math.floor(value.getTime() / 1000) : Math.floor(Number(value))
	return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 0
}

export const makeMessagesSocket = (config: SocketConfig) => {
	const {
		logger,
		linkPreviewImageThumbnailWidth,
		generateHighQualityLinkPreview,
		options: httpRequestOptions,
		patchMessageBeforeSending,
		cachedGroupMetadata,
		enableRecentMessageCache,
		maxMsgRetryCount
	} = config
	const sock = makeNewsletterSocket(config)
	const {
		ev,
		authState,
		messageMutex,
		signalRepository,
		upsertMessage,
		query,
		fetchPrivacySettings,
		sendNode,
		groupMetadata,
		groupToggleEphemeral,
		registerSocketEndHandler
	} = sock

	const getLIDForPN = signalRepository.lidMapping.getLIDForPN.bind(signalRepository.lidMapping)

	// Ported from upstream 7.3.1 (#3277): strip device suffixes, prefer the LID WhatsApp knows for each phone
	// number, and list every person once so each of their devices gets exactly one copy.
	const statusAudienceTarget = async (entry: string) => {
		const user = jidNormalizedUser(entry)
		if (!isPnUser(user)) {
			return user
		}

		try {
			const lid = await getLIDForPN(user)
			return lid ? jidNormalizedUser(lid) : user
		} catch {
			return user // no local mapping: keep the phone-number JID
		}
	}

	const normaliseStatusAudience = async (statusJidList?: string[]) => {
		if (!statusJidList?.length) {
			logger.warn('statusJidList is empty, so nobody will see this status')
			return []
		}

		const targets = await Promise.all(statusJidList.map(statusAudienceTarget))
		return Array.from(new Set(targets))
	}

	/**
	 * Set of tctoken storage JIDs with a fire-and-forget `issuePrivacyTokens` IQ in flight.
	 * Prevents duplicate IQs from rapid back-to-back sends before `senderTimestamp` persists.
	 * Entries are always removed in `.finally()`, so the set is bounded by concurrency.
	 */
	const inFlightTcTokenIssuance = new Set<string>()

	const userDevicesCache =
		config.userDevicesCache ||
		new NodeCache<JidWithDevice[]>({
			stdTTL: DEFAULT_CACHE_TTLS.USER_DEVICES, // 5 minutes
			useClones: false
		})
	/** Serializes writes to userDevicesCache across USync refresh and device-notification handling. */
	const devicesMutex = makeMutex()

	// Initialize message retry manager if enabled
	const messageRetryManager = enableRecentMessageCache ? new MessageRetryManager(logger, maxMsgRetryCount) : null

	/** messages you scheduled with WhatsApp's own scheduler, kept so they can be unscheduled */
	const scheduledMessageCache: CacheStore =
		config.scheduledMessageCache ||
		(new NodeCache<string | PendingScheduledMessage>({
			stdTTL: SCHEDULED_MESSAGE_RETENTION_SECONDS,
			useClones: false
		}) as CacheStore)

	// Prevent race conditions in Signal session encryption by user
	const encryptionMutex = makeKeyedMutex()

	let mediaConn: Promise<MediaConnInfo> | undefined
	/** Per-socket media host; updated whenever media_conn is fetched. Defaults to the public WhatsApp host. */
	let mediaHost: string = DEF_MEDIA_HOST
	const refreshMediaConn = async (forceGet = false): Promise<MediaConnInfo> => {
		const media = await mediaConn
		if (!media || forceGet || new Date().getTime() - media.fetchDate.getTime() > media.ttl * 1000) {
			mediaConn = (async () => {
				const result = await query({
					tag: 'iq',
					attrs: {
						type: 'set',
						xmlns: 'w:m',
						to: S_WHATSAPP_NET
					},
					content: [{ tag: 'media_conn', attrs: {} }]
				})
				const mediaConnNode = getBinaryNodeChild(result, 'media_conn')!
				// TODO: explore full length of data that whatsapp provides
				const node: MediaConnInfo = {
					hosts: getBinaryNodeChildren(mediaConnNode, 'host').map(({ attrs }) => ({
						hostname: attrs.hostname!,
						maxContentLengthBytes: +attrs.maxContentLengthBytes!
					})),
					auth: mediaConnNode.attrs.auth!,
					ttl: +mediaConnNode.attrs.ttl!,
					fetchDate: new Date()
				}
				logger.debug('fetched media conn')
				if (node.hosts[0]) {
					mediaHost = node.hosts[0].hostname
				}

				return node
			})()
		}

		return mediaConn!
	}

	/**
	 * generic send receipt function
	 * used for receipts of phone call, read, delivery etc.
	 * */
	const sendReceipt = async (
		jid: string,
		participant: string | undefined,
		messageIds: string[],
		type: MessageReceiptType
	) => {
		if (!messageIds || messageIds.length === 0) {
			throw new Boom('missing ids in receipt')
		}

		const node: BinaryNode = {
			tag: 'receipt',
			attrs: {
				id: messageIds[0]!
			}
		}
		const isReadReceipt = type === 'read' || type === 'read-self'
		if (isReadReceipt) {
			node.attrs.t = unixTimestampSeconds().toString()
		}

		if (type === 'sender' && (isPnUser(jid) || isLidUser(jid))) {
			node.attrs.recipient = jid
			node.attrs.to = participant!
		} else {
			node.attrs.to = jid
			if (participant) {
				node.attrs.participant = participant
			}
		}

		if (type) {
			node.attrs.type = type
		}

		const remainingMessageIds = messageIds.slice(1)
		if (remainingMessageIds.length) {
			node.content = [
				{
					tag: 'list',
					attrs: {},
					content: remainingMessageIds.map(id => ({
						tag: 'item',
						attrs: { id }
					}))
				}
			]
		}

		logger.debug({ attrs: node.attrs, messageIds }, 'sending receipt for messages')
		await sendNode(node)
	}

	/** Correctly bulk send receipts to multiple chats, participants */
	const sendReceipts = async (keys: WAMessageKey[], type: MessageReceiptType) => {
		const recps = aggregateMessageKeysNotFromMe(keys)
		for (const { jid, participant, messageIds } of recps) {
			await sendReceipt(jid, participant, messageIds, type)
		}
	}

	/** Bulk read messages. Keys can be from different chats & participants */
	const readMessages = async (keys: WAMessageKey[]) => {
		const privacySettings = await fetchPrivacySettings()
		// based on privacy settings, we have to change the read type
		const readType = privacySettings.readreceipts === 'all' ? 'read' : 'read-self'
		await sendReceipts(keys, readType)
	}

	/** Device info with wire JID */
	type DeviceWithJid = JidWithDevice & {
		jid: string
	}

	/** Fetch all the devices we've to send a message to */
	const getUSyncDevices = async (
		jids: string[],
		useCache: boolean,
		ignoreZeroDevices: boolean
	): Promise<DeviceWithJid[]> => {
		const deviceResults: DeviceWithJid[] = []

		if (!useCache) {
			logger.debug('not using cache for devices')
		}

		const toFetch: string[] = []

		const jidsWithUser = jids
			.map(jid => {
				const decoded = jidDecode(jid)
				const user = decoded?.user
				const device = decoded?.device
				const isExplicitDevice = typeof device === 'number' && device >= 0

				if (isExplicitDevice && user) {
					deviceResults.push({
						user,
						device,
						jid
					})
					return null
				}

				jid = jidNormalizedUser(jid)
				return { jid, user }
			})
			.filter(jid => jid !== null)

		let mgetDevices: undefined | Record<string, FullJid[] | undefined>

		if (useCache && userDevicesCache.mget) {
			const usersToFetch = jidsWithUser.map(j => j?.user).filter(Boolean) as string[]
			mgetDevices = await userDevicesCache.mget(usersToFetch)
		}

		for (const { jid, user } of jidsWithUser) {
			if (useCache) {
				const devices =
					mgetDevices?.[user!] ||
					(userDevicesCache.mget ? undefined : ((await userDevicesCache.get(user!)) as FullJid[]))
				if (devices) {
					const devicesWithJid = devices.map(d => ({
						...d,
						jid: jidEncode(d.user, d.server, d.device)
					}))
					deviceResults.push(...devicesWithJid)

					logger.trace({ user }, 'using cache for devices')
				} else {
					toFetch.push(jid)
				}
			} else {
				toFetch.push(jid)
			}
		}

		if (!toFetch.length) {
			return deviceResults
		}

		const requestedLidUsers = new Set<string>()
		for (const jid of toFetch) {
			if (isLidUser(jid) || isHostedLidUser(jid)) {
				const user = jidDecode(jid)?.user
				if (user) requestedLidUsers.add(user)
			}
		}

		const query = new USyncQuery().withContext('message').withDeviceProtocol().withLIDProtocol()

		for (const jid of toFetch) {
			query.withUser(new USyncUser().withId(jid)) // todo: investigate - the idea here is that <user> should have an inline lid field with the lid being the pn equivalent
		}

		const result = await sock.executeUSyncQuery(query)

		if (result) {
			// TODO: LID MAP this stuff (lid protocol will now return lid with devices)
			const lidResults = result.list.filter(a => !!a.lid)
			if (lidResults.length > 0) {
				logger.trace('Storing LID maps from device call')
				await signalRepository.lidMapping.storeLIDPNMappings(lidResults.map(a => ({ lid: a.lid as string, pn: a.id })))

				// Force-refresh sessions for newly mapped LIDs to align identity addressing
				try {
					const lids = lidResults.map(a => a.lid as string)
					if (lids.length) {
						await assertSessions(lids, true)
					}
				} catch (e) {
					logger.warn({ e, count: lidResults.length }, 'failed to assert sessions for newly mapped LIDs')
				}
			}

			const extracted = extractDeviceJids(
				result?.list,
				authState.creds.me!.id,
				authState.creds.me!.lid!,
				ignoreZeroDevices
			)
			const deviceMap: { [_: string]: FullJid[] } = {}

			for (const item of extracted) {
				deviceMap[item.user] = deviceMap[item.user] || []
				deviceMap[item.user]?.push(item)
			}

			// Process each user's devices as a group for bulk LID migration
			for (const [user, userDevices] of Object.entries(deviceMap)) {
				const isLidUser = requestedLidUsers.has(user)

				// Process all devices for this user
				for (const item of userDevices) {
					const finalJid = isLidUser
						? jidEncode(user, item.server, item.device)
						: jidEncode(item.user, item.server, item.device)

					deviceResults.push({
						...item,
						jid: finalJid
					})

					logger.debug(
						{
							user: item.user,
							device: item.device,
							finalJid,
							usedLid: isLidUser
						},
						'Processed device with LID priority'
					)
				}
			}

			await devicesMutex.mutex(async () => {
				if (userDevicesCache.mset) {
					// if the cache supports mset, we can set all devices in one go
					await userDevicesCache.mset(Object.entries(deviceMap).map(([key, value]) => ({ key, value })))
				} else {
					for (const key in deviceMap) {
						if (deviceMap[key]) await userDevicesCache.set(key, deviceMap[key])
					}
				}
			})

			const userDeviceUpdates: { [userId: string]: string[] } = {}
			for (const [userId, devices] of Object.entries(deviceMap)) {
				if (devices && devices.length > 0) {
					userDeviceUpdates[userId] = devices.map(d => d.device?.toString() || '0')
				}
			}

			if (Object.keys(userDeviceUpdates).length > 0) {
				try {
					await authState.keys.set({ 'device-list': userDeviceUpdates })
					logger.debug(
						{ userCount: Object.keys(userDeviceUpdates).length },
						'stored user device lists for bulk migration'
					)
				} catch (error) {
					logger.warn({ error }, 'failed to store user device lists')
				}
			}
		}

		return deviceResults
	}

	/**
	 * Update Member Label
	 */
	const updateMemberLabel = (jid: string, memberLabel: string) => {
		return relayMessage(
			jid,
			{
				protocolMessage: {
					type: proto.Message.ProtocolMessage.Type.GROUP_MEMBER_LABEL_CHANGE,
					memberLabel: {
						label: memberLabel?.slice(0, 30),
						labelTimestamp: unixTimestampSeconds()
					}
				}
			},
			{
				additionalNodes: [
					{
						tag: 'meta',
						attrs: {
							tag_reason: 'user_update',
							appdata: 'member_tag'
						},
						content: undefined
					}
				]
			}
		)
	}

	const assertSessions = async (jids: string[], force?: boolean) => {
		let didFetchNewSession = false
		const uniqueJids = [...new Set(jids)]
		const jidsRequiringFetch: string[] = []

		logger.debug({ jids }, 'assertSessions call with jids')

		for (const jid of uniqueJids) {
			if (!force) {
				const sessionValidation = await signalRepository.validateSession(jid)
				if (sessionValidation.exists) {
					continue
				}
			}

			jidsRequiringFetch.push(jid)
		}

		if (jidsRequiringFetch.length) {
			// LID if mapped, otherwise original
			const wireJids = [
				...jidsRequiringFetch.filter(jid => !!isLidUser(jid) || !!isHostedLidUser(jid)),
				...(
					(await signalRepository.lidMapping.getLIDsForPNs(
						jidsRequiringFetch.filter(jid => !!isPnUser(jid) || !!isHostedPnUser(jid))
					)) || []
				).map(a => a.lid)
			]

			logger.debug({ jidsRequiringFetch, wireJids }, 'fetching sessions')
			const result = await query({
				tag: 'iq',
				attrs: {
					xmlns: 'encrypt',
					type: 'get',
					to: S_WHATSAPP_NET
				},
				content: [
					{
						tag: 'key',
						attrs: {},
						content: wireJids.map(jid => {
							const attrs: { [key: string]: string } = { jid }
							if (force) attrs.reason = 'identity'
							return { tag: 'user', attrs }
						})
					}
				]
			})
			await parseAndInjectE2ESessions(result, signalRepository)
			didFetchNewSession = true
		}

		return didFetchNewSession
	}

	const sendPeerDataOperationMessage = async (
		pdoMessage: proto.Message.IPeerDataOperationRequestMessage
	): Promise<string> => {
		//TODO: for later, abstract the logic to send a Peer Message instead of just PDO - useful for App State Key Resync with phone
		if (!authState.creds.me?.id) {
			throw new Boom('Not authenticated')
		}

		const protocolMessage: proto.IMessage = {
			protocolMessage: {
				peerDataOperationRequestMessage: pdoMessage,
				type: proto.Message.ProtocolMessage.Type.PEER_DATA_OPERATION_REQUEST_MESSAGE
			}
		}

		const meJid = jidNormalizedUser(authState.creds.me.id)

		const msgId = await relayMessage(meJid, protocolMessage, {
			additionalAttributes: {
				category: 'peer',

				push_priority: 'high_force'
			},
			additionalNodes: [
				{
					tag: 'meta',
					attrs: { appdata: 'default' }
				}
			]
		})

		return msgId
	}

	const createParticipantNodes = async (
		recipientJids: string[],
		message: proto.IMessage,
		extraAttrs?: BinaryNode['attrs'],
		dsmMessage?: proto.IMessage
	) => {
		if (!recipientJids.length) {
			return { nodes: [] as BinaryNode[], shouldIncludeDeviceIdentity: false }
		}

		const patched = await patchMessageBeforeSending(message, recipientJids)
		const patchedMessages = Array.isArray(patched)
			? patched
			: recipientJids.map(jid => ({ recipientJid: jid, message: patched }))

		let shouldIncludeDeviceIdentity = false
		const meId = authState.creds.me!.id
		const meLid = authState.creds.me?.lid
		const meLidUser = meLid ? jidDecode(meLid)?.user : null

		const encryptionPromises = (patchedMessages as any).map(
			async ({ recipientJid: jid, message: patchedMessage }: any) => {
				try {
					if (!jid) return null

					let msgToEncrypt = patchedMessage

					if (dsmMessage) {
						const { user: targetUser } = jidDecode(jid)!
						const { user: ownPnUser } = jidDecode(meId)!
						const ownLidUser = meLidUser

						const isOwnUser = targetUser === ownPnUser || (ownLidUser && targetUser === ownLidUser)
						const isExactSenderDevice = jid === meId || (meLid && jid === meLid)

						if (isOwnUser && !isExactSenderDevice) {
							msgToEncrypt = dsmMessage
							logger.debug({ jid, targetUser }, 'Using DSM for own device')
						}
					}

					const bytes = encodeWAMessage(msgToEncrypt)
					const mutexKey = jid

					const node = await encryptionMutex.mutex(mutexKey, async () => {
						const { type, ciphertext } = await signalRepository.encryptMessage({ jid, data: bytes })

						if (type === 'pkmsg') {
							shouldIncludeDeviceIdentity = true
						}

						return {
							tag: 'to',
							attrs: { jid },
							content: [
								{
									tag: 'enc',
									attrs: { v: '2', type, ...(extraAttrs || {}) },
									content: ciphertext
								}
							]
						}
					})

					return node
				} catch (err) {
					logger.error({ jid, err }, 'Failed to encrypt for recipient')
					return null
				}
			}
		)

		const nodes = (await Promise.all(encryptionPromises)).filter(node => node !== null) as BinaryNode[]

		if (recipientJids.length > 0 && nodes.length === 0) {
			throw new Boom('All encryptions failed', { statusCode: 500 })
		}

		return { nodes, shouldIncludeDeviceIdentity }
	}

	const relayMessage = async (
		jid: string,
		message: proto.IMessage,
		{
			messageId: msgId,
			participant,
			additionalAttributes,
			additionalNodes,
			useUserDevicesCache,
			useCachedGroupMetadata,
			statusJidList,
			encMediaType
		}: MessageRelayOptions
	) => {
		const meId = assertMeId(authState.creds)
		const meLid = authState.creds.me?.lid
		const isRetryResend = Boolean(participant?.jid)
		let shouldIncludeDeviceIdentity = isRetryResend
		const statusJid = 'status@broadcast'

		// make button messages visible to everyone (see getButtonNodes)
		if (!additionalNodes?.some(n => n.tag === 'biz')) {
			const buttonNodes = getButtonNodes(message, jid)
			if (buttonNodes) {
				additionalNodes = [...(additionalNodes || []), ...buttonNodes]
			}
		}

		const { user, server } = jidDecode(jid)!
		const isGroup = server === 'g.us'
		const isStatus = jid === statusJid
		const isLid = server === 'lid'
		const isNewsletter = server === 'newsletter'
		const isGroupOrStatus = isGroup || isStatus
		const finalJid = jid

		msgId = msgId || generateMessageIDV2(meId)
		useUserDevicesCache = useUserDevicesCache !== false
		useCachedGroupMetadata = useCachedGroupMetadata !== false && !isStatus

		const participants: BinaryNode[] = []
		const destinationJid = !isStatus ? finalJid : statusJid
		const binaryNodeContent: BinaryNode[] = []
		const devices: DeviceWithJid[] = []
		let reportingMessage: proto.IMessage | undefined

		const meMsg: proto.IMessage = {
			deviceSentMessage: {
				destinationJid,
				message
			},
			messageContextInfo: message.messageContextInfo
		}

		const extraAttrs: BinaryNodeAttributes = {}

		if (participant) {
			if (!isGroup && !isStatus) {
				additionalAttributes = { ...additionalAttributes, device_fanout: 'false' }
			}

			const { user, device } = jidDecode(participant.jid)!
			devices.push({
				user,
				device,
				jid: participant.jid
			})
		}

		await authState.keys.transaction(async () => {
			// Look INSIDE wrappers (group status, view-once, ephemeral…) so the enc node still carries mediatype=
			// a scheduled message is wrapped, so its real media type is passed in
			const mediaType = encMediaType ?? getMediaType(normalizeMessageContent(message) || message)
			if (mediaType) {
				extraAttrs['mediatype'] = mediaType
			}

			if (isNewsletter) {
				const patched = patchMessageBeforeSending ? await patchMessageBeforeSending(message, []) : message
				const bytes = encodeNewsletterMessage(patched as proto.IMessage)
				binaryNodeContent.push({
					tag: 'plaintext',
					attrs: {},
					content: bytes
				})
				const stanza: BinaryNode = {
					tag: 'message',
					attrs: {
						to: jid,
						id: msgId,
						type: getMessageType(message),
						...(additionalAttributes || {})
					},
					content: binaryNodeContent
				}
				logger.debug({ msgId }, `sending newsletter message to ${jid}`)
				await sendNode(stanza)
				return
			}

			if (normalizeMessageContent(message)?.pinInChatMessage || normalizeMessageContent(message)?.reactionMessage) {
				extraAttrs['decrypt-fail'] = 'hide' // todo: expand for reactions and other types
			}

			if (isGroupOrStatus && !isRetryResend) {
				const [groupData, senderKeyMap] = await Promise.all([
					(async () => {
						let groupData = useCachedGroupMetadata && cachedGroupMetadata ? await cachedGroupMetadata(jid) : undefined // todo: should we rely on the cache specially if the cache is outdated and the metadata has new fields?
						if (groupData && Array.isArray(groupData?.participants)) {
							logger.trace({ jid, participants: groupData.participants.length }, 'using cached group metadata')
						} else if (!isStatus) {
							groupData = await groupMetadata(jid) // TODO: start storing group participant list + addr mode in Signal & stop relying on this
						}

						return groupData
					})(),
					(async () => {
						if (!participant && !isStatus) {
							// what if sender memory is less accurate than the cached metadata
							// on participant change in group, we should do sender memory manipulation
							const result = await authState.keys.get('sender-key-memory', [jid]) // TODO: check out what if the sender key memory doesn't include the LID stuff now?
							return result[jid] || {}
						}

						return {}
					})()
				])

				const participantsList = groupData ? groupData.participants.map(p => p.id) : []

				if (groupData?.ephemeralDuration && groupData.ephemeralDuration > 0) {
					additionalAttributes = {
						...additionalAttributes,
						expiration: groupData.ephemeralDuration.toString()
					}
				}

				if (isStatus) {
					participantsList.push(...(await normaliseStatusAudience(statusJidList)))
				}

				const additionalDevices = await getUSyncDevices(participantsList, !!useUserDevicesCache, false)
				devices.push(...additionalDevices)

				if (isGroup) {
					additionalAttributes = {
						...additionalAttributes,
						addressing_mode: groupData?.addressingMode || 'lid'
					}
				}

				const patched = await patchMessageBeforeSending(message)
				if (Array.isArray(patched)) {
					throw new Boom('Per-jid patching is not supported in groups')
				}

				const bytes = encodeWAMessage(patched)
				reportingMessage = patched
				const groupAddressingMode = additionalAttributes?.['addressing_mode'] || groupData?.addressingMode || 'lid'
				const groupSenderIdentity = groupAddressingMode === 'lid' && meLid ? meLid : meId

				const { ciphertext, senderKeyDistributionMessage } = await signalRepository.encryptGroupMessage({
					group: destinationJid,
					data: bytes,
					meId: groupSenderIdentity
				})

				const senderKeyRecipients: string[] = []
				for (const device of devices) {
					const deviceJid = device.jid
					const hasKey = !!senderKeyMap[deviceJid]
					if (
						(!hasKey || !!participant) &&
						!isHostedLidUser(deviceJid) &&
						!isHostedPnUser(deviceJid) &&
						device.device !== 99
					) {
						//todo: revamp all this logic
						// the goal is to follow with what I said above for each group, and instead of a true false map of ids, we can set an array full of those the app has already sent pkmsgs
						senderKeyRecipients.push(deviceJid)
						senderKeyMap[deviceJid] = true
					}
				}

				if (senderKeyRecipients.length) {
					logger.debug({ senderKeyJids: senderKeyRecipients }, 'sending new sender key')

					const senderKeyMsg: proto.IMessage = {
						senderKeyDistributionMessage: {
							axolotlSenderKeyDistributionMessage: senderKeyDistributionMessage,
							groupId: destinationJid
						}
					}

					const senderKeySessionTargets = senderKeyRecipients
					await assertSessions(senderKeySessionTargets)

					const result = await createParticipantNodes(senderKeyRecipients, senderKeyMsg, extraAttrs)
					shouldIncludeDeviceIdentity = shouldIncludeDeviceIdentity || result.shouldIncludeDeviceIdentity

					participants.push(...result.nodes)
				}

				binaryNodeContent.push({
					tag: 'enc',
					attrs: { v: '2', type: 'skmsg', ...extraAttrs },
					content: ciphertext
				})

				await authState.keys.set({ 'sender-key-memory': { [jid]: senderKeyMap } })
			} else {
				// ADDRESSING CONSISTENCY: Match own identity to conversation context
				// TODO: investigate if this is true
				let ownId = meId
				if (isLid && meLid) {
					ownId = meLid
					logger.debug({ to: jid, ownId }, 'Using LID identity for @lid conversation')
				} else {
					logger.debug({ to: jid, ownId }, 'Using PN identity for @s.whatsapp.net conversation')
				}

				const { user: ownUser } = jidDecode(ownId)!
				if (!participant) {
					const patchedForReporting = await patchMessageBeforeSending(message, [jid])
					reportingMessage = Array.isArray(patchedForReporting)
						? patchedForReporting.find(item => item.recipientJid === jid) || patchedForReporting[0]
						: patchedForReporting
				}

				if (!isRetryResend) {
					const targetUserServer = isLid ? 'lid' : 's.whatsapp.net'
					devices.push({
						user,
						device: 0,
						jid: jidEncode(user, targetUserServer, 0) // rajeh, todo: this entire logic is convoluted and weird.
					})

					if (user !== ownUser) {
						const ownUserServer = isLid ? 'lid' : 's.whatsapp.net'
						const ownUserForAddressing = isLid && meLid ? jidDecode(meLid)!.user : jidDecode(meId)!.user

						devices.push({
							user: ownUserForAddressing,
							device: 0,
							jid: jidEncode(ownUserForAddressing, ownUserServer, 0)
						})
					}

					if (additionalAttributes?.['category'] !== 'peer') {
						// Clear placeholders and enumerate actual devices
						devices.length = 0

						// Use conversation-appropriate sender identity
						const senderIdentity =
							isLid && meLid
								? jidEncode(jidDecode(meLid)?.user!, 'lid', undefined)
								: jidEncode(jidDecode(meId)?.user!, 's.whatsapp.net', undefined)

						// Enumerate devices for sender and target with consistent addressing
						const sessionDevices = await getUSyncDevices([senderIdentity, jid], true, false)
						devices.push(...sessionDevices)

						logger.debug(
							{
								deviceCount: devices.length,
								devices: devices.map(d => `${d.user}:${d.device}@${jidDecode(d.jid)?.server}`)
							},
							'Device enumeration complete with unified addressing'
						)
					}
				}

				const allRecipients: string[] = []
				const meRecipients: string[] = []
				const otherRecipients: string[] = []
				const { user: mePnUser } = jidDecode(meId)!
				const { user: meLidUser } = meLid ? jidDecode(meLid)! : { user: null }

				for (const { user, jid } of devices) {
					const isExactSenderDevice = jid === meId || (meLid && jid === meLid)
					if (isExactSenderDevice) {
						logger.debug({ jid, meId, meLid }, 'Skipping exact sender device (whatsmeow pattern)')
						continue
					}

					// Check if this is our device (could match either PN or LID user)
					const isMe = user === mePnUser || user === meLidUser

					if (isMe) {
						meRecipients.push(jid)
					} else {
						otherRecipients.push(jid)
					}

					allRecipients.push(jid)
				}

				await assertSessions(allRecipients)

				const [
					{ nodes: meNodes, shouldIncludeDeviceIdentity: s1 },
					{ nodes: otherNodes, shouldIncludeDeviceIdentity: s2 }
				] = await Promise.all([
					// For own devices: use DSM if available (1:1 chats only)
					createParticipantNodes(meRecipients, meMsg || message, extraAttrs),
					createParticipantNodes(otherRecipients, message, extraAttrs, meMsg)
				])
				participants.push(...meNodes)
				participants.push(...otherNodes)

				if (meRecipients.length > 0 || otherRecipients.length > 0) {
					extraAttrs['phash'] = generateParticipantHashV2([...meRecipients, ...otherRecipients])
				}

				shouldIncludeDeviceIdentity = shouldIncludeDeviceIdentity || s1 || s2
			}

			if (isRetryResend) {
				const isParticipantLid = isLidUser(participant!.jid)
				const isMe = areJidsSameUser(participant!.jid, isParticipantLid ? meLid : meId)

				let messageToSend = message
				if (isGroupOrStatus) {
					let groupSenderIdentity: string | undefined
					if (meLid && (await signalRepository.hasSenderKey({ group: destinationJid, meId: meLid }))) {
						groupSenderIdentity = meLid
					} else if (await signalRepository.hasSenderKey({ group: destinationJid, meId })) {
						groupSenderIdentity = meId
					}

					if (groupSenderIdentity) {
						try {
							const skdm = await signalRepository.getSenderKeyDistributionMessage({
								group: destinationJid,
								meId: groupSenderIdentity
							})
							messageToSend = {
								...message,
								senderKeyDistributionMessage: {
									groupId: destinationJid,
									axolotlSenderKeyDistributionMessage: skdm
								}
							}
						} catch (err) {
							logger.warn({ err, jid: destinationJid }, 'failed to build SKDM for retry, sending without it')
						}
					}
				}

				const encodedMessageToSend = isMe
					? encodeWAMessage({
							deviceSentMessage: {
								destinationJid,
								message: messageToSend
							}
						})
					: encodeWAMessage(messageToSend)

				const { type, ciphertext: encryptedContent } = await signalRepository.encryptMessage({
					data: encodedMessageToSend,
					jid: participant!.jid
				})

				binaryNodeContent.push({
					tag: 'enc',
					attrs: {
						v: '2',
						type,
						count: participant!.count.toString()
					},
					content: encryptedContent
				})
			}

			if (participants.length) {
				if (additionalAttributes?.['category'] === 'peer') {
					const peerNode = participants[0]?.content?.[0] as BinaryNode
					if (peerNode) {
						binaryNodeContent.push(peerNode) // push only enc
					}
				} else {
					binaryNodeContent.push({
						tag: 'participants',
						attrs: {},

						content: participants
					})
				}
			}

			const stanza: BinaryNode = {
				tag: 'message',
				attrs: {
					id: msgId,
					to: destinationJid,
					type: getMessageType(message),
					...(additionalAttributes || {})
				},
				content: binaryNodeContent
			}

			// if the participant to send to is explicitly specified (generally retry recp)
			// ensure the message is only sent to that person
			// if a retry receipt is sent to everyone -- it'll fail decryption for everyone else who received the msg
			if (participant) {
				if (isJidGroup(destinationJid)) {
					stanza.attrs.to = destinationJid
					stanza.attrs.participant = participant.jid
				} else if (areJidsSameUser(participant.jid, meId)) {
					stanza.attrs.to = participant.jid
					stanza.attrs.recipient = destinationJid
				} else {
					stanza.attrs.to = participant.jid
				}
			} else {
				stanza.attrs.to = destinationJid
			}

			if (shouldIncludeDeviceIdentity) {
				;(stanza.content as BinaryNode[]).push({
					tag: 'device-identity',
					attrs: {},
					content: encodeSignedDeviceIdentity(authState.creds.account!, true)
				})

				logger.debug({ jid }, 'adding device identity')
			}

			if (
				!isNewsletter &&
				!isRetryResend &&
				reportingMessage?.messageContextInfo?.messageSecret &&
				shouldIncludeReportingToken(reportingMessage)
			) {
				try {
					const encoded = encodeWAMessage(reportingMessage)
					const reportingKey: WAMessageKey = {
						id: msgId,
						fromMe: true,
						remoteJid: destinationJid,
						participant: participant?.jid
					}
					const reportingNode = await getMessageReportingToken(encoded, reportingMessage, reportingKey)
					if (reportingNode) {
						;(stanza.content as BinaryNode[]).push(reportingNode)
						logger.trace({ jid }, 'added reporting token to message')
					}
				} catch (error: any) {
					logger.warn({ jid, trace: error?.stack }, 'failed to attach reporting token')
				}
			}

			// WA Web never attaches tctoken to peer (AppStateSync) messages — server rejects with 479
			const isPeerMessage = additionalAttributes?.['category'] === 'peer'
			const is1on1Send = !isGroup && !isRetryResend && !isStatus && !isNewsletter && !isPeerMessage

			// Resolve destination to LID for tctoken storage — matches Signal session key pattern
			const tcTokenJid = is1on1Send ? await resolveTcTokenJid(destinationJid, getLIDForPN) : destinationJid
			const contactTcTokenData = is1on1Send ? await authState.keys.get('tctoken', [tcTokenJid]) : {}
			const existingTokenEntry = contactTcTokenData[tcTokenJid]
			let tcTokenBuffer = existingTokenEntry?.token

			// Treat expired tokens the same as missing — clear from cache
			if (tcTokenBuffer?.length && isTcTokenExpired(existingTokenEntry?.timestamp)) {
				logger.debug({ jid: destinationJid, timestamp: existingTokenEntry?.timestamp }, 'tctoken expired, clearing')
				tcTokenBuffer = undefined
				// Preserve senderTimestamp so the fire-and-forget issuance dedupe survives cleanup.
				const cleared =
					existingTokenEntry?.senderTimestamp !== undefined
						? { token: Buffer.alloc(0), senderTimestamp: existingTokenEntry.senderTimestamp }
						: null
				try {
					await authState.keys.set({ tctoken: { [tcTokenJid]: cleared } })
				} catch (err: any) {
					logger.debug({ jid: destinationJid, err: err?.message }, 'failed to persist tctoken expiry cleanup')
				}
			}

			if (tcTokenBuffer?.length && sock.serverProps.privacyTokenOn1to1) {
				;(stanza.content as BinaryNode[]).push({
					tag: 'tctoken',
					attrs: {},
					content: tcTokenBuffer
				})
			}

			if (additionalNodes && additionalNodes.length > 0) {
				;(stanza.content as BinaryNode[]).push(...additionalNodes)
			}

			// a poll vote and an event answer carry a <meta> marker, also on a retry that resends the stored message
			const addonMetaAttrs = getAddonMetaAttrs(message)
			if (addonMetaAttrs) {
				const stanzaContent = stanza.content as BinaryNode[]
				const meta = stanzaContent.find(node => node.tag === 'meta')
				if (meta) {
					Object.assign(meta.attrs, addonMetaAttrs)
				} else {
					stanzaContent.push({ tag: 'meta', attrs: addonMetaAttrs })
				}
			}

			logger.debug({ msgId }, `sending message to ${participants.length} devices`)

			await sendNode(stanza)

			// Fire-and-forget: issue our token to the contact AFTER message send.
			// WA Web skips protocol messages and PSA/bot contacts (TcTokenChatAction: isRegularUser)
			const isProtocolMsg = !!normalizeMessageContent(message)?.protocolMessage
			const isBotOrPSA = destinationJid === PSA_WID || isJidBot(destinationJid) || isJidMetaAI(destinationJid)
			if (
				is1on1Send &&
				!isProtocolMsg &&
				!isBotOrPSA &&
				shouldSendNewTcToken(existingTokenEntry?.senderTimestamp) &&
				!inFlightTcTokenIssuance.has(tcTokenJid)
			) {
				inFlightTcTokenIssuance.add(tcTokenJid)
				const issueTimestamp = unixTimestampSeconds()
				const getPNForLID = signalRepository.lidMapping.getPNForLID.bind(signalRepository.lidMapping)
				resolveIssuanceJid(destinationJid, sock.serverProps.lidTrustedTokenIssueToLid, getLIDForPN, getPNForLID)
					.then(issueJid => issuePrivacyTokens([issueJid], issueTimestamp))
					.then(async result => {
						await storeTcTokensFromIqResult({
							result,
							fallbackJid: tcTokenJid,
							keys: authState.keys,
							getLIDForPN
						})

						const currentData = await authState.keys.get('tctoken', [tcTokenJid])
						const currentEntry = currentData[tcTokenJid]
						const indexWrite = await buildMergedTcTokenIndexWrite(authState.keys, [tcTokenJid])
						await authState.keys.set({
							tctoken: {
								[tcTokenJid]: {
									token: Buffer.alloc(0),
									...currentEntry,
									senderTimestamp: issueTimestamp
								},
								...indexWrite
							}
						})
					})
					.catch(err => {
						logger.debug({ jid: destinationJid, err: err?.message }, 'fire-and-forget tctoken issuance failed')
					})
					.finally(() => {
						inFlightTcTokenIssuance.delete(tcTokenJid)
					})
			}

			// Add message to retry cache if enabled
			if (messageRetryManager && !participant) {
				messageRetryManager.addRecentMessage(destinationJid, msgId, message)
			}
		}, meId)

		return msgId
	}

	const getMessageType = (message: proto.IMessage) => {
		const normalizedMessage = normalizeMessageContent(message)
		if (!normalizedMessage) return 'text'

		if (normalizedMessage.reactionMessage || normalizedMessage.encReactionMessage) {
			return 'reaction'
		}

		if (
			normalizedMessage.pollCreationMessage ||
			normalizedMessage.pollCreationMessageV2 ||
			normalizedMessage.pollCreationMessageV3 ||
			normalizedMessage.pollUpdateMessage
		) {
			return 'poll'
		}

		if (normalizedMessage.eventMessage) {
			return 'event'
		}

		if (getMediaType(normalizedMessage) !== '') {
			return 'media'
		}

		return 'text'
	}

	const getMediaType = (message: proto.IMessage) => {
		if (message.albumMessage) {
			// the album parent stanza: without mediatype="collection" the app does not group the album in groups
			return 'collection'
		} else if (message.imageMessage) {
			return 'image'
		} else if (message.videoMessage) {
			return message.videoMessage.gifPlayback ? 'gif' : 'video'
		} else if (message.audioMessage) {
			return message.audioMessage.ptt ? 'ptt' : 'audio'
		} else if (message.contactMessage) {
			return 'vcard'
		} else if (message.documentMessage) {
			return 'document'
		} else if (message.contactsArrayMessage) {
			return 'contact_array'
		} else if (message.liveLocationMessage) {
			return 'livelocation'
		} else if (message.stickerMessage) {
			return 'sticker'
		} else if (message.stickerPackMessage) {
			return 'sticker_pack'
		} else if (message.listMessage) {
			return 'list'
		} else if (message.listResponseMessage) {
			return 'list_response'
		} else if (message.buttonsResponseMessage) {
			return 'buttons_response'
		} else if (message.orderMessage) {
			return 'order'
		} else if (message.productMessage) {
			return 'product'
		} else if (message.interactiveResponseMessage) {
			return 'native_flow_response'
		} else if (message.groupInviteMessage) {
			return 'url'
		}

		return ''
	}

	const issuePrivacyTokens = async (jids: string[], timestamp?: number) => {
		const t = (timestamp ?? unixTimestampSeconds()).toString()
		const result = await query({
			tag: 'iq',
			attrs: {
				to: S_WHATSAPP_NET,
				type: 'set',
				xmlns: 'privacy'
			},
			content: [
				{
					tag: 'tokens',
					attrs: {},
					content: jids.map(jid => ({
						tag: 'token',
						attrs: {
							jid: jidNormalizedUser(jid),
							t,
							type: 'trusted_contact'
						}
					}))
				}
			]
		})

		return result
	}

	const waUploadToServer = getWAUploadToServer(config, refreshMediaConn)

	const waitForMsgMediaUpdate = bindWaitForEvent(ev, 'messages.media-update')

	registerSocketEndHandler(() => {
		if (!config.userDevicesCache && userDevicesCache.close) {
			userDevicesCache.close()
		}

		mediaConn = undefined
		if (messageRetryManager) {
			messageRetryManager.clear()
		}
	})

	/** Keeps a scheduled message you sent so it can be unscheduled later */
	const rememberScheduledMessage = async (
		key: WAMessageKey,
		scheduled: ReturnType<typeof encryptScheduledMessage>,
		scheduledTimestamp: number
	) => {
		const pending: PendingScheduledMessage = {
			key: { remoteJid: key.remoteJid, fromMe: true, id: key.id, participant: key.participant },
			encIv: Buffer.from(scheduled.encIv).toString('base64'),
			encPayload: Buffer.from(scheduled.encPayload).toString('base64'),
			outerMessageSecret: Buffer.from(scheduled.messageSecret).toString('base64'),
			revealKey: Buffer.from(scheduled.revealKey).toString('base64'),
			scheduledTimestamp
		}
		try {
			await scheduledMessageCache.set(pendingScheduledMessageCacheKey(scheduled.revealKeyId), pending)
			await scheduledMessageCache.set(sentScheduledMessageCacheKey(key.remoteJid!, key.id!), scheduled.revealKeyId)
		} catch (error) {
			logger.warn({ error, key }, 'scheduled message could not be stored')
		}
	}

	const forgetScheduledMessage = async (key: WAMessageKey, revealKeyId: string) => {
		await scheduledMessageCache.del(pendingScheduledMessageCacheKey(revealKeyId))
		await scheduledMessageCache.del(sentScheduledMessageCacheKey(key.remoteJid!, key.id!))
	}

	/**
	 * Cancels a message you scheduled with this socket, before it is posted:
	 * a MESSAGE_UNSCHEDULE protocol message with edit="7" and `<meta type="scheduled_message"><key rkid/></meta>`
	 */
	const unscheduleMessage = async (jid: string, key: WAMessageKey) => {
		if (!key.id) {
			throw new Boom('The scheduled message key needs an id', { statusCode: 400 })
		}

		const revealKeyId = await scheduledMessageCache.get<string>(sentScheduledMessageCacheKey(jid, key.id))
		if (!revealKeyId) {
			throw new Boom('No scheduled message from this socket has this key', { statusCode: 404 })
		}

		if (!(await scheduledMessageCache.get(pendingScheduledMessageCacheKey(revealKeyId)))) {
			await scheduledMessageCache.del(sentScheduledMessageCacheKey(jid, key.id))
			throw new Boom('This scheduled message was already posted or unscheduled', { statusCode: 404 })
		}

		const target: WAMessageKey = {
			remoteJid: jid,
			fromMe: true,
			id: key.id,
			...(key.participant ? { participant: key.participant } : {})
		}
		await relayMessage(
			jid,
			{ protocolMessage: { key: target, type: proto.Message.ProtocolMessage.Type.MESSAGE_UNSCHEDULE } },
			{
				messageId: generateMessageIDV2(authState.creds.me?.id),
				additionalAttributes: { edit: '7' },
				additionalNodes: [buildScheduledMessageMetaNode(revealKeyId)]
			}
		)
		await forgetScheduledMessage(target, revealKeyId)
		ev.emit('messages.update', [
			{ key: target, update: { message: null, messageStubType: proto.WebMessageInfo.StubType.REVOKE } }
		])
	}

	/** Where the secret of a poll or an event is: given, in the secret store, or in `getMessage` */
	const resolveAddonSecret = async (what: string, key: WAMessageKey, given?: Uint8Array) => {
		if (!key.id || !key.remoteJid) {
			throw new Boom(`${what} requires the key of the message it answers`, { statusCode: 400 })
		}

		let secret = given || sock.secretStore.getSecret(key.id)
		if (!secret && config.getMessage) {
			const stored = await config.getMessage(key)
			secret =
				(stored &&
					(stored.messageContextInfo?.messageSecret ||
						normalizeMessageContent(stored)?.messageContextInfo?.messageSecret)) ||
				undefined
		}

		if (!secret?.length) {
			throw new Boom(`${what}: the secret of that message is not available`, { statusCode: 404 })
		}

		return new Uint8Array(secret)
	}

	/** Who made the message and who answers it, as the encryption wants them */
	const resolveAddonJids = (key: WAMessageKey) => {
		const me = authState.creds.me!
		const creator = jidNormalizedUser(key.fromMe ? me.id : key.participant || key.remoteJid!)
		const responder = jidNormalizedUser(isLidUser(creator) && me.lid ? me.lid : me.id)
		return { creator, responder }
	}

	/** `pollVote` and `eventResponse` are encrypted with the secret of the poll or event they answer */
	const buildAddonContent = async (content: AnyMessageContent): Promise<proto.IMessage | undefined> => {
		if ('pollVote' in content && content.pollVote) {
			const { key, selectedOptions, messageSecret } = content.pollVote
			if (!Array.isArray(selectedOptions)) {
				throw new Boom('pollVote.selectedOptions must be an array; pass an empty one to remove the vote', {
					statusCode: 400
				})
			}

			const hashes = new Map<string, Uint8Array>()
			for (const option of selectedOptions) {
				if (typeof option === 'string' ? !option : option?.length !== 32) {
					throw new Boom('Each poll vote option must be an option name or its 32 byte hash', { statusCode: 400 })
				}

				const hash = typeof option === 'string' ? new Uint8Array(sha256(Buffer.from(option))) : option
				hashes.set(Buffer.from(hash).toString('base64'), hash)
			}

			const secret = await resolveAddonSecret('pollVote', key, messageSecret)
			const { creator, responder } = resolveAddonJids(key)
			const vote = encryptPollVote([...hashes.values()], {
				pollCreatorJid: creator,
				pollMsgId: key.id!,
				pollEncKey: secret,
				voterJid: responder
			})
			return {
				pollUpdateMessage: {
					pollCreationMessageKey: {
						remoteJid: key.remoteJid,
						fromMe: !!key.fromMe,
						id: key.id,
						...(key.participant ? { participant: key.participant } : {})
					},
					vote,
					senderTimestampMs: Date.now()
				}
			}
		}

		if ('eventResponse' in content && content.eventResponse) {
			const { key, response, extraGuestCount, messageSecret } = content.eventResponse
			const T = proto.Message.EventResponseMessage.EventResponseType
			const map = { going: T.GOING, notGoing: T.NOT_GOING, maybe: T.MAYBE } as const
			if (!Object.prototype.hasOwnProperty.call(map, response)) {
				throw new Boom('eventResponse.response must be going, notGoing or maybe', { statusCode: 400 })
			}

			if (extraGuestCount !== undefined && (!Number.isInteger(extraGuestCount) || extraGuestCount < 0)) {
				throw new Boom('eventResponse.extraGuestCount must be a whole number, 0 or more', { statusCode: 400 })
			}

			const secret = await resolveAddonSecret('eventResponse', key, messageSecret)
			const { creator, responder } = resolveAddonJids(key)
			const enc = encryptEventResponse(
				{ response: map[response], timestampMs: Date.now(), extraGuestCount },
				{ eventCreatorJid: creator, eventMsgId: key.id!, eventEncKey: secret, responderJid: responder }
			)
			return {
				encEventResponseMessage: {
					eventCreationMessageKey: {
						remoteJid: key.remoteJid,
						fromMe: !!key.fromMe,
						id: key.id,
						...(key.participant ? { participant: key.participant } : {})
					},
					...enc
				}
			}
		}

		return undefined
	}

	const messagesSock = {
		...sock,
		userDevicesCache,
		devicesMutex,
		issuePrivacyTokens,
		assertSessions,
		relayMessage,
		sendReceipt,
		sendReceipts,
		readMessages,
		refreshMediaConn,
		// Function (not getter) so the spread in chats.ts preserves the live closure binding.
		getMediaHost: () => mediaHost,
		waUploadToServer,
		fetchPrivacySettings,
		sendPeerDataOperationMessage,
		createParticipantNodes,
		getUSyncDevices,
		messageRetryManager,
		updateMemberLabel,
		updateMediaMessage: async (message: WAMessage) => {
			const content = assertMediaContent(message.message)
			const mediaKey = content.mediaKey!
			const meId = authState.creds.me!.id
			const node = encryptMediaRetryRequest(message.key, mediaKey, meId)

			let error: Error | undefined = undefined
			await Promise.all([
				sendNode(node),
				waitForMsgMediaUpdate(async update => {
					const result = update.find(c => c.key.id === message.key.id)
					if (result) {
						if (result.error) {
							error = result.error
						} else {
							try {
								const media = decryptMediaRetryData(result.media!, mediaKey, result.key.id!)
								if (media.result !== proto.MediaRetryNotification.ResultType.SUCCESS) {
									const resultStr = proto.MediaRetryNotification.ResultType[media.result!]
									throw new Boom(`Media re-upload failed by device (${resultStr})`, {
										data: media,
										statusCode: getStatusCodeForMediaRetry(media.result!) || 404
									})
								}

								content.directPath = media.directPath
								content.url = getUrlFromDirectPath(content.directPath!, mediaHost)

								logger.debug({ directPath: media.directPath, key: result.key }, 'media update successful')
							} catch (err: any) {
								error = err
							}
						}

						return true
					}
				})
			])

			if (error) {
				throw error
			}

			ev.emit('messages.update', [{ key: message.key, update: { message: message.message } }])

			return message
		},
		sendMessage: async (jid: string, content: AnyMessageContent, options: MiscMessageGenerationOptions = {}) => {
			const userJid = authState.creds.me!.id
			if (
				typeof content === 'object' &&
				'disappearingMessagesInChat' in content &&
				typeof content['disappearingMessagesInChat'] !== 'undefined' &&
				isJidGroup(jid)
			) {
				const { disappearingMessagesInChat } = content
				const value =
					typeof disappearingMessagesInChat === 'boolean'
						? disappearingMessagesInChat
							? WA_DEFAULT_EPHEMERAL
							: 0
						: disappearingMessagesInChat
				await groupToggleEphemeral(jid, value)
			} else {
				const scheduledTimestamp =
					options.scheduledTimestamp === undefined ? undefined : toScheduledSeconds(options.scheduledTimestamp)
				if (options.scheduledTimestamp !== undefined) {
					if (!scheduledTimestamp) {
						throw new Boom('scheduledTimestamp must be a Date or a time in unix seconds', { statusCode: 400 })
					}

					if (scheduledTimestamp <= unixTimestampSeconds()) {
						throw new Boom('A message can only be scheduled for a time in the future', { statusCode: 400 })
					}

					// not channels, bots, status or broadcasts
					if (!(isPnUser(jid) || isLidUser(jid) || isJidGroup(jid)) || isJidBot(jid)) {
						throw new Boom('Messages can only be scheduled in individual chats and groups', { statusCode: 400 })
					}

					if (
						('delete' in content && content.delete) ||
						('edit' in content && content.edit) ||
						('pin' in content && content.pin) ||
						('react' in content && content.react)
					) {
						throw new Boom('Edits, deletes, pins and reactions cannot be scheduled', { statusCode: 400 })
					}
				}

				const addonContent = await buildAddonContent(content)
				const fullMsg = addonContent
					? generateWAMessageFromContent(jid, addonContent, {
							userJid,
							messageId: options.messageId || generateMessageIDV2(sock.user?.id),
							timestamp: options.timestamp
						})
					: await generateWAMessage(jid, content, {
							logger,
							userJid,
							getUrlInfo: text =>
								getUrlInfo(text, {
									thumbnailWidth: linkPreviewImageThumbnailWidth,
									fetchOpts: {
										timeout: 3_000,
										...(httpRequestOptions || {})
									},
									logger,
									uploadImage: generateHighQualityLinkPreview ? waUploadToServer : undefined
								}),
							//TODO: CACHE
							getProfilePicUrl: sock.profilePictureUrl,
							getCallLink: sock.createCallLink,
							upload: waUploadToServer,
							mediaCache: config.mediaCache,
							options: config.options,
							messageId: generateMessageIDV2(sock.user?.id),
							...options
						})
				sock.secretStore.remember(fullMsg)
				const isEventMsg = 'event' in content && !!content.event
				const isDeleteMsg = 'delete' in content && !!content.delete
				const isEditMsg = 'edit' in content && !!content.edit
				const isPinMsg = 'pin' in content && !!content.pin
				const isPollMessage = 'poll' in content && !!content.poll
				const additionalAttributes: BinaryNodeAttributes = {}
				const additionalNodes: BinaryNode[] = []
				// required for delete
				if (isDeleteMsg) {
					// if the chat is a group, and I am not the author, then delete the message as an admin
					if (isJidGroup(content.delete?.remoteJid as string) && !content.delete?.fromMe) {
						additionalAttributes.edit = '8'
					} else {
						additionalAttributes.edit = '7'
					}
				} else if (isEditMsg) {
					additionalAttributes.edit = '1'
				} else if (isPinMsg) {
					additionalAttributes.edit = '2'
				} else if (isPollMessage) {
					additionalNodes.push({
						tag: 'meta',
						attrs: {
							polltype: 'creation'
						}
					} as BinaryNode)
				} else if (isEventMsg) {
					additionalNodes.push({
						tag: 'meta',
						attrs: {
							event_type: 'creation'
						}
					} as BinaryNode)
				}

				let scheduled: ReturnType<typeof encryptScheduledMessage> | undefined
				let encMediaType: string | undefined
				if (scheduledTimestamp) {
					const reason = getUnschedulableReason(fullMsg.message)
					if (reason) {
						throw new Boom(`This message cannot be scheduled: ${reason}`, { statusCode: 400 })
					}

					// the stanza keeps the type and mediatype of the message inside; the key goes in <meta>
					const original = fullMsg.message!
					scheduled = encryptScheduledMessage(original)
					additionalAttributes.type = getMessageType(original)
					encMediaType = getMediaType(normalizeMessageContent(original) || original)
					additionalNodes.push(
						buildScheduledMessageMetaNode(scheduled.revealKeyId, {
							scheduledTimestamp,
							revealKey: scheduled.revealKey
						})
					)
					fullMsg.message = scheduled.wrapped
					await rememberScheduledMessage(fullMsg.key, scheduled, scheduledTimestamp)
				}

				try {
					await relayMessage(jid, fullMsg.message!, {
						messageId: fullMsg.key.id!,
						useCachedGroupMetadata: options.useCachedGroupMetadata,
						additionalAttributes,
						statusJidList: options.statusJidList,
						additionalNodes,
						...(scheduled ? { encMediaType } : {})
					})
				} catch (error) {
					// keep the record when the outcome is unknown, so a later post still matches
					const statusCode = error instanceof Boom ? error.output.statusCode : undefined
					if (
						scheduled &&
						statusCode !== DisconnectReason.timedOut &&
						statusCode !== DisconnectReason.connectionClosed
					) {
						await forgetScheduledMessage(fullMsg.key, scheduled.revealKeyId)
					}

					throw error
				}

				// a scheduled message is not in the chat yet, so it is not added as an own message
				if (config.emitOwnEvents && !scheduled) {
					process.nextTick(async () => {
						await messageMutex.mutex(() => upsertMessage(fullMsg, 'append'))
					})
				}

				return fullMsg
			}
		}
	}

	/**
	 * Post a status inside a GROUP (the "group status" shown in the group's header).
	 * content: any normal message content ({ text }, { image }, { video }, { audio } ...).
	 */
	const sendGroupStatus = async (
		groupJid: string,
		content: AnyMessageContent,
		options: MiscMessageGenerationOptions & { backgroundColor?: string; font?: number } = {}
	) => {
		if (!isJidGroup(groupJid)) {
			throw new Boom('sendGroupStatus needs a group JID (...@g.us)', { statusCode: 400 })
		}

		const userJid = authState.creds.me!.id
		const inner = await generateWAMessageContent(content, {
			logger,
			jid: groupJid,
			upload: waUploadToServer,
			mediaCache: config.mediaCache,
			options: config.options,
			backgroundColor: options.backgroundColor,
			font: options.font
		})
		const secret = randomBytes(32)
		const full = generateWAMessageFromContent(
			groupJid,
			{
				messageContextInfo: { messageSecret: secret },
				groupStatusMessageV2: { message: { ...inner, messageContextInfo: { messageSecret: secret } } }
			},
			{ userJid, messageId: generateMessageIDV2(userJid) }
		)
		await relayMessage(groupJid, full.message!, { messageId: full.key.id! })
		return full
	}

	/**
	 * Post a normal status (story). statusJidList = who receives it; your own number is always
	 * added, and anyone in content.mentions is added too so mentioned people actually get it.
	 */
	const sendStatus = async (
		content: AnyMessageContent,
		options: MiscMessageGenerationOptions & { statusJidList: string[]; backgroundColor?: string; font?: number }
	) => {
		const me = jidNormalizedUser(authState.creds.me!.id)
		const mentions = ((content as { mentions?: string[] }).mentions || []).map(j => jidNormalizedUser(j))
		const list = Array.from(new Set([me, ...(options.statusJidList || []).map(j => jidNormalizedUser(j)), ...mentions]))
		return messagesSock.sendMessage('status@broadcast', content, { ...options, statusJidList: list })
	}

	/**
	 * Send several photos/videos as ONE grouped album (the swipeable album bubble).
	 */
	const sendAlbum = async (
		jid: string,
		items: Array<({ image: WAMediaUpload } | { video: WAMediaUpload }) & { caption?: string }>,
		options: MiscMessageGenerationOptions = {}
	) => {
		if (!Array.isArray(items) || items.length < 2) {
			throw new Boom('sendAlbum needs at least 2 images/videos', { statusCode: 400 })
		}

		const userJid = authState.creds.me!.id
		const images = items.filter(i => 'image' in i).length
		const videos = items.filter(i => 'video' in i).length
		const albumMsg = generateWAMessageFromContent(
			jid,
			{ albumMessage: { expectedImageCount: images, expectedVideoCount: videos } },
			{ userJid, messageId: generateMessageIDV2(userJid), quoted: options.quoted }
		)
		await relayMessage(jid, albumMsg.message!, { messageId: albumMsg.key.id! })

		const sent: WAMessage[] = [albumMsg]
		for (const item of items) {
			const full = await generateWAMessage(jid, item as AnyMessageContent, {
				logger,
				userJid,
				upload: waUploadToServer,
				mediaCache: config.mediaCache,
				options: config.options,
				messageId: generateMessageIDV2(userJid),
				...options
			})
			// the link between an album and its photos/videos lives in the message-level context info
			full.message!.messageContextInfo = {
				...(full.message!.messageContextInfo || {}),
				messageAssociation: {
					associationType: proto.MessageAssociation.AssociationType.MEDIA_ALBUM,
					parentMessageKey: albumMsg.key
				}
			}

			await relayMessage(jid, full.message!, { messageId: full.key.id! })
			sent.push(full)
		}

		return sent
	}

	// ───────────────────────── animation helpers ─────────────────────────
	const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

	/**
	 * Animate ONE message by editing it through a list of frames (spinners, slot reels, progress bars).
	 * Edits are spaced out (min 700ms) so WhatsApp doesn't rate-limit them. Returns the message.
	 */
	const animate = async (
		jid: string,
		frames: string[],
		options: MiscMessageGenerationOptions & { interval?: number } = {}
	) => {
		if (!Array.isArray(frames) || frames.length === 0) {
			throw new Boom('animate needs at least one frame', { statusCode: 400 })
		}

		const interval = Math.max(700, options.interval ?? 1200)
		const sendOptions = { ...options }
		delete (sendOptions as { interval?: number }).interval
		const first = (await messagesSock.sendMessage(jid, { text: frames[0]! }, sendOptions))!
		for (let i = 1; i < frames.length; i++) {
			await sleep(interval)
			try {
				await messagesSock.sendMessage(jid, { text: frames[i]!, edit: first.key })
			} catch (err) {
				logger.warn({ err }, 'animate: edit failed, stopping early')
				break
			}
		}

		return first
	}

	/** Type a message out in chunks (an edit-based typewriter effect). */
	const typewriter = async (
		jid: string,
		text: string,
		options: MiscMessageGenerationOptions & { interval?: number; steps?: number } = {}
	) => {
		const words = text.split(/(\s+)/)
		const steps = Math.max(2, Math.min(options.steps ?? 8, 14))
		const per = Math.max(1, Math.ceil(words.length / steps))
		const frames: string[] = []
		for (let i = per; i < words.length + per; i += per) {
			const part = words.slice(0, Math.min(i, words.length)).join('')
			frames.push(i >= words.length ? part : `${part}▌`)
		}

		return animate(jid, frames, options)
	}

	/** Count down in place: "Heist starts in 5… 4… 3…". */
	const countdown = async (
		jid: string,
		seconds: number,
		options: MiscMessageGenerationOptions & { label?: string; doneText?: string } = {}
	) => {
		const n = Math.max(1, Math.min(Math.floor(seconds), 20))
		const label = options.label ?? 'Starting in'
		const frames: string[] = []
		for (let i = n; i >= 1; i--) {
			frames.push(`${label} *${i}*`)
		}

		frames.push(options.doneText ?? '🚀 *GO!*')
		const rest = { ...options }
		delete (rest as { label?: string }).label
		delete (rest as { doneText?: string }).doneText
		return animate(jid, frames, { ...rest, interval: 1000 })
	}

	// ───────────────────────── waiting for people (game building blocks) ─────────────────────────
	const sameUser = (a?: string | null, b?: string | null) => {
		if (!a || !b) return false
		return jidNormalizedUser(a).split('@')[0] === jidNormalizedUser(b).split('@')[0]
	}

	const senderMatches = (m: WAMessage, from?: string | string[]) => {
		if (!from) return true
		const list = Array.isArray(from) ? from : [from]
		const ids = [m.key.participant, m.key.participantAlt, m.key.remoteJid, m.key.remoteJidAlt]
		return list.some(f => ids.some(i => sameUser(i, f)))
	}

	/** Wait for the next message in a chat (optionally only from certain people / matching a filter). */
	const waitForMessage = (
		jid: string,
		options: {
			from?: string | string[]
			timeout?: number
			filter?: (m: WAMessage) => boolean
			includeSelf?: boolean
		} = {}
	) =>
		new Promise<WAMessage | null>(resolve => {
			const timeout = options.timeout ?? 30_000
			const done = (m: WAMessage | null) => {
				clearTimeout(timer)
				ev.off('messages.upsert', handler)
				resolve(m)
			}

			const handler = ({ messages }: { messages: WAMessage[] }) => {
				for (const m of messages) {
					if (!m.message || (m.key.fromMe && !options.includeSelf) || m.key.remoteJid !== jid) continue
					if (!senderMatches(m, options.from)) continue
					if (options.filter && !options.filter(m)) continue
					return done(m)
				}
			}

			const timer = setTimeout(() => done(null), timeout)
			ev.on('messages.upsert', handler)
		})

	/** Wait for a plain-text reply; resolves with { text, message } or null on timeout. */
	const waitForReply = async (
		jid: string,
		from?: string | string[],
		options: { timeout?: number; includeSelf?: boolean; filter?: (text: string, m: WAMessage) => boolean } = {}
	) => {
		const m = await waitForMessage(jid, {
			from,
			timeout: options.timeout,
			includeSelf: options.includeSelf,
			filter: m2 => {
				const t = m2.message?.conversation || m2.message?.extendedTextMessage?.text || ''
				return !!t && (!options.filter || options.filter(t, m2))
			}
		})
		if (!m) return null
		return { text: m.message?.conversation || m.message?.extendedTextMessage?.text || '', message: m }
	}

	/** Wait for a button / list tap. Resolves with the tapped id (or null on timeout). */
	const waitForButton = async (
		jid: string,
		from?: string | string[],
		options: { timeout?: number; includeSelf?: boolean } = {}
	) => {
		const idOf = (m: WAMessage) => {
			const c = normalizeMessageContent(m.message) || m.message
			let id =
				c?.buttonsResponseMessage?.selectedButtonId ||
				c?.templateButtonReplyMessage?.selectedId ||
				c?.listResponseMessage?.singleSelectReply?.selectedRowId ||
				''
			const nf = c?.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson
			if (!id && nf) {
				try {
					id = JSON.parse(nf)?.id || ''
				} catch {}
			}

			return id
		}

		const m = await waitForMessage(jid, {
			from,
			timeout: options.timeout,
			includeSelf: options.includeSelf,
			filter: m2 => !!idOf(m2)
		})
		return m ? { id: idOf(m), message: m } : null
	}

	/** Wait for someone to react to a given message (e.g. "first to react 🔫 wins"). */
	const waitForReaction = (
		target: WAMessageKey,
		options: { from?: string | string[]; emoji?: string; timeout?: number; includeSelf?: boolean } = {}
	) =>
		new Promise<{ emoji: string; from: string } | null>(resolve => {
			const done = (r: { emoji: string; from: string } | null) => {
				clearTimeout(timer)
				ev.off('messages.reaction', handler)
				resolve(r)
			}

			const handler = (events: { key: WAMessageKey; reaction: proto.IReaction }[]) => {
				for (const e of events) {
					if (e.key.id !== target.id || !e.reaction.text) continue
					const who = e.reaction.key?.participant || e.reaction.key?.remoteJid || ''
					if (e.reaction.key?.fromMe && !options.includeSelf) continue
					if (options.emoji && e.reaction.text !== options.emoji) continue
					if (
						options.from &&
						!(Array.isArray(options.from) ? options.from : [options.from]).some(f => sameUser(who, f))
					)
						continue
					return done({ emoji: e.reaction.text, from: who })
				}
			}

			const timer = setTimeout(() => done(null), options.timeout ?? 30_000)
			ev.on('messages.reaction', handler)
		})

	// ───────────────────────── polls as quizzes ─────────────────────────
	/** Send a poll and get the message back (hand it to collectVotes). */
	const sendQuiz = (
		jid: string,
		question: string,
		answers: string[],
		options: MiscMessageGenerationOptions & { selectableCount?: number } = {}
	) => {
		const { selectableCount, ...rest } = options
		return messagesSock.sendMessage(
			jid,
			{ poll: { name: question, values: answers, selectableCount: selectableCount ?? 1 } },
			rest
		)
	}

	/**
	 * Collect votes on a poll you sent for `timeout` ms.
	 * Resolves with { voters: { "Answer": ["jid", ...] }, byVoter: { jid: ["Answer"] } }.
	 */
	const collectVotes = (pollMsg: WAMessage, options: { timeout?: number } = {}) =>
		new Promise<{ voters: Record<string, string[]>; byVoter: Record<string, string[]> }>(resolve => {
			const poll =
				pollMsg.message?.pollCreationMessage ||
				pollMsg.message?.pollCreationMessageV2 ||
				pollMsg.message?.pollCreationMessageV3
			const names = (poll?.options || []).map(o => o.optionName!).filter(Boolean)
			// make sure the secret + option names are known even if this poll was not seen before
			sock.secretStore.remember(pollMsg)
			const byVoter: Record<string, string[]> = {}
			const finish = () => {
				clearTimeout(timer)
				ev.off('poll.vote', handler)
				const voters: Record<string, string[]> = {}
				for (const n of names) voters[n] = []
				for (const [v, picks] of Object.entries(byVoter)) {
					for (const pick of picks) voters[pick]?.push(v)
				}

				resolve({ voters, byVoter })
			}

			const handler = (votes: BaileysEventMap['poll.vote']) => {
				for (const v of votes) {
					if (v.pollKey.id !== pollMsg.key.id) continue
					byVoter[v.voter] = v.options.filter(o => names.includes(o))
				}
			}

			const timer = setTimeout(finish, options.timeout ?? 30_000)
			ev.on('poll.vote', handler)
		})

	// ───────────────────────── polite sending ─────────────────────────
	const queues = new Map<string, Promise<unknown>>()
	const lastSentAt = new Map<string, number>()

	/**
	 * Send through a per-chat queue with a small random gap between messages — gentler on WhatsApp
	 * (lower ban risk) for broadcasts, game rounds and anything that sends many messages quickly.
	 */
	const sendQueued = (
		jid: string,
		content: AnyMessageContent,
		options: MiscMessageGenerationOptions & { minGap?: number; jitter?: number } = {}
	) => {
		const { minGap = 900, jitter = 500, ...sendOptions } = options
		const prev = queues.get(jid) || Promise.resolve()
		const next = prev
			.catch(() => undefined)
			.then(async () => {
				const wait = (lastSentAt.get(jid) || 0) + minGap + Math.random() * jitter - Date.now()
				if (wait > 0) await sleep(wait)
				try {
					return await messagesSock.sendMessage(jid, content, sendOptions)
				} finally {
					lastSentAt.set(jid, Date.now())
				}
			})
		queues.set(jid, next)
		void next.finally(() => {
			if (queues.get(jid) === next) queues.delete(jid)
		})
		return next
	}

	/** Send the same content to many chats, one at a time, with a delay between each. */
	const sendBulk = async (jids: string[], content: AnyMessageContent, options: { delay?: number } = {}) => {
		const results: { jid: string; ok: boolean; error?: string }[] = []
		for (const j of jids) {
			try {
				await messagesSock.sendMessage(j, content)
				results.push({ jid: j, ok: true })
			} catch (err: any) {
				results.push({ jid: j, ok: false, error: String(err?.message || err) })
			}

			await sleep((options.delay ?? 2500) + Math.random() * 1000)
		}

		return results
	}

	// ───────────────────────── app-state key repair / deleteForMe ─────────────────────────
	let lastKeyCheck = 0

	/** Ask your phone to send the app-state key again (needed for chatModify / deleteForMe). */
	const requestAppStateKey = async () => {
		const id = authState.creds.myAppStateKeyId
		if (!id || !authState.creds.me?.id) return false
		await relayMessage(
			jidNormalizedUser(authState.creds.me.id),
			{
				protocolMessage: {
					type: proto.Message.ProtocolMessage.Type.APP_STATE_SYNC_KEY_REQUEST,
					appStateSyncKeyRequest: { keyIds: [{ keyId: Buffer.from(id, 'base64') }] }
				}
			},
			{
				additionalAttributes: { category: 'peer', push_priority: 'high_force' },
				additionalNodes: [{ tag: 'meta', attrs: { appdata: 'default' } }]
			}
		)
		return true
	}

	/**
	 * Check that the app-state key is stored; if not, ask the phone for it.
	 * Runs automatically after connecting (set `autoRepairAppStateKey: false` to disable).
	 */
	const ensureAppStateKey = async (options: { force?: boolean } = {}) => {
		const keyId = authState.creds.myAppStateKeyId || null
		const present = !!keyId && !!(await sock.getAppStateSyncKey(keyId))
		if (present) return { present: true, requested: false, keyId }
		if (!keyId)
			return {
				present: false,
				requested: false,
				keyId,
				reason: 'no key id yet (link the device / wait for the first sync)'
			}
		if (!options.force && Date.now() - lastKeyCheck < 10 * 60_000)
			return { present: false, requested: false, keyId, reason: 'asked recently' }
		lastKeyCheck = Date.now()
		let requested = false
		try {
			requested = await requestAppStateKey()
		} catch (err) {
			logger.warn({ err }, 'app-state key request failed')
		}

		return { present: false, requested, keyId }
	}

	/**
	 * Delete a message only for you (it disappears from your own chat list, nobody else is affected).
	 * Throws a clear error if the app-state key is missing (and asks your phone for it).
	 */
	const deleteForMe = async (key: WAMessageKey, timestamp?: number) => {
		const state = await ensureAppStateKey()
		if (!state.present) {
			throw new Boom(
				'App-state key is missing, so "delete for me" cannot be synced. Your phone was asked for it — open WhatsApp on the phone and retry, or re-link the device.',
				{ statusCode: 428 }
			)
		}

		return sock.chatModify(
			{ deleteForMe: { deleteMedia: false, key, timestamp: timestamp ?? unixTimestampSeconds() } },
			key.remoteJid!
		)
	}

	if (config.autoRepairAppStateKey !== false) {
		ev.on('connection.update', ({ connection }) => {
			if (connection !== 'open') return
			// give the first app-state sync a moment to deliver the key before checking
			const t = setTimeout(() => ensureAppStateKey().catch(() => undefined), 25_000)
			;(t as unknown as { unref?: () => void }).unref?.()
		})
	}

	// ───────────────────────── diagnose ─────────────────────────
	/** One call that tells you whether the connection is healthy. */
	const diagnose = async () => {
		const creds = authState.creds
		const out: Record<string, unknown> = {
			connected: sock.ws.isOpen,
			user: creds.me?.id || null,
			lid: creds.me?.lid || null,
			syncState: sock.getSyncState(),
			queues: queues.size,
			secretStore: {
				size: sock.secretStore.size,
				persistent: sock.secretStore.persistent,
				path: sock.secretStore.path || null
			}
		}
		try {
			const keyId = creds.myAppStateKeyId || null
			out.appStateKey = { id: keyId, present: !!keyId && !!(await sock.getAppStateSyncKey(keyId)) }
		} catch (err) {
			out.appStateKey = { error: String(err) }
		}

		try {
			out.preKeysOnServer = await sock.getAvailablePreKeysOnServer()
		} catch (err) {
			out.preKeysOnServer = null
		}

		out.registered = creds.registered
		out.nextPreKeyId = creds.nextPreKeyId
		out.firstUnuploadedPreKeyId = creds.firstUnuploadedPreKeyId
		const problems: string[] = []
		if (!out.connected) problems.push('socket is not open')
		if ((out.appStateKey as any)?.present === false)
			problems.push('app-state key missing (use ensureAppStateKey / re-link)')
		if (typeof out.preKeysOnServer === 'number' && out.preKeysOnServer < 10) problems.push('few pre-keys on the server')
		out.problems = problems
		out.healthy = problems.length === 0
		return out
	}

	// ───────────────────────── media helpers ─────────────────────────
	/** Build a 512x512 webp sticker (with pack name / author) from an image, gif or video. */
	const makeSticker = (input: Buffer | Uint8Array | string, options: StickerOptions = {}) =>
		buildSticker(input, options)

	/** Make a sticker and send it. */
	const sendSticker = async (
		jid: string,
		input: Buffer | Uint8Array | string,
		options: StickerOptions & MiscMessageGenerationOptions = {}
	) => {
		const { pack, author, emojis, fit, quality, animated, ...sendOptions } = options
		const sticker = await buildSticker(input, { pack, author, emojis, fit, quality, animated })
		return messagesSock.sendMessage(jid, { sticker }, sendOptions)
	}

	/** Convert audio/video to a voice note (ogg/opus, needs ffmpeg) and send it as one. */
	const sendVoiceNote = async (
		jid: string,
		input: Buffer | Uint8Array | string,
		options: MiscMessageGenerationOptions = {}
	) => {
		const audio = await toVoiceNote(input)
		return messagesSock.sendMessage(jid, { audio, ptt: true, mimetype: 'audio/ogg; codecs=opus' }, options)
	}

	/** Open a view-once message: returns { type, buffer, mimetype, caption } (resend it with sendMessage). */
	const openViewOnce = async (msg: WAMessage) => {
		const wrapped = msg.message
		const inner = normalizeMessageContent(wrapped)
		const type = (['imageMessage', 'videoMessage', 'audioMessage'] as const).find(t => inner?.[t])
		if (!type || !inner) throw new Boom('That message has no image/video/audio to open', { statusCode: 400 })
		const media = inner[type] as proto.Message.IImageMessage & proto.Message.IVideoMessage & proto.Message.IAudioMessage
		const buffer = await downloadMediaMessage(
			{ ...msg, message: { [type]: media } } as WAMessage,
			'buffer',
			{},
			{ logger, reuploadRequest: messagesSock.updateMediaMessage }
		)
		return {
			type: type.replace('Message', '') as 'image' | 'video' | 'audio',
			buffer: buffer,
			mimetype: media.mimetype || undefined,
			caption: media.caption || undefined,
			viewOnce: !!media.viewOnce
		}
	}

	// ───────────────────────── events (RSVP) ─────────────────────────
	/** Send a WhatsApp event card. */
	const sendEvent = (
		jid: string,
		event: {
			name: string
			description?: string
			start: Date | number
			end?: Date | number
			location?: string
			call?: 'audio' | 'video'
			extraGuestsAllowed?: boolean
		},
		options: MiscMessageGenerationOptions = {}
	) => {
		const toDate = (d: Date | number) => (d instanceof Date ? d : new Date(d))
		return messagesSock.sendMessage(
			jid,
			{
				event: {
					name: event.name,
					description: event.description,
					startDate: toDate(event.start),
					endDate: event.end ? toDate(event.end) : undefined,
					location: event.location ? { name: event.location } : undefined,
					call: event.call,
					extraGuestsAllowed: event.extraGuestsAllowed
				}
			},
			options
		)
	}

	/**
	 * Collect RSVPs for an event you sent, for `timeout` ms.
	 * Resolves with { going: [jid], notGoing: [jid], maybe: [jid], byVoter: { jid: 'going' | 'not_going' | 'maybe' } }.
	 */
	const collectRsvps = (eventMsg: WAMessage, options: { timeout?: number } = {}) =>
		new Promise<{
			going: string[]
			notGoing: string[]
			maybe: string[]
			byVoter: Record<string, 'going' | 'not_going' | 'maybe'>
		}>(resolve => {
			sock.secretStore.remember(eventMsg)
			const T = proto.Message.EventResponseMessage.EventResponseType
			const byVoter: Record<string, 'going' | 'not_going' | 'maybe'> = {}
			const finish = () => {
				clearTimeout(timer)
				ev.off('messages.update', handler)
				const pick = (k: string) => Object.keys(byVoter).filter(v => byVoter[v] === k)
				resolve({ going: pick('going'), notGoing: pick('not_going'), maybe: pick('maybe'), byVoter })
			}

			const handler = (updates: BaileysEventMap['messages.update']) => {
				for (const u of updates) {
					if (u.key.id !== eventMsg.key.id) continue
					for (const r of u.update.eventResponses || []) {
						const who = r.eventResponseMessageKey?.participant || r.eventResponseMessageKey?.remoteJid || ''
						const kind = r.eventResponseMessage?.response
						byVoter[who] = kind === T.GOING ? 'going' : kind === T.NOT_GOING ? 'not_going' : 'maybe'
					}
				}
			}

			const timer = setTimeout(finish, options.timeout ?? 60_000)
			ev.on('messages.update', handler)
		})

	return {
		...messagesSock,
		scheduledMessageCache,
		unscheduleMessage,
		requestAppStateKey,
		ensureAppStateKey,
		deleteForMe,
		diagnose,
		makeSticker,
		sendSticker,
		sendVoiceNote,
		openViewOnce,
		hasFfmpeg,
		sendEvent,
		collectRsvps,
		sendGroupStatus,
		sendStatus,
		sendAlbum,
		animate,
		typewriter,
		countdown,
		waitForMessage,
		waitForReply,
		waitForButton,
		waitForReaction,
		sendQuiz,
		collectVotes,
		sendQueued,
		sendBulk
	}
}
