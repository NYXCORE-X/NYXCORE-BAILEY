/**
 * Status (stories): post text or media, view and react.
 */
import type { AnySock } from './shared'

export const makeStatus = (sock: AnySock) => {
	// ── status shortcuts ──
	const ownJid = () => String(sock.authState?.creds?.me?.id || '')

	/** Post a text status. recipients = jids that may see it (your own number is added automatically). */
	const postTextStatus = async (
		text: string,
		recipients: string[] = [],
		opts: { backgroundColor?: string; font?: number } = {}
	) => sock.sendStatus({ text }, { statusJidList: recipients, ...opts })

	/** Post an image or video status. media = { image: Buffer|{url} } or { video: … } with optional caption. */
	const postMediaStatus = async (media: Record<string, unknown>, recipients: string[] = []) =>
		sock.sendStatus(media, { statusJidList: recipients })

	/**
	 * Post a status that mentions people. They get a "mentioned you in a status" notice and can see it,
	 * even when they are not in your contacts. mentions = phone numbers or jids.
	 */
	const postStatusWithMentions = async (
		content: { text: string } | Record<string, unknown>,
		mentions: string[],
		opts: { backgroundColor?: string; font?: number } = {}
	) => {
		const jids = mentions.map(m =>
			String(m).includes('@') ? String(m) : `${String(m).replace(/\D/g, '')}@s.whatsapp.net`
		)
		if (!jids.length) throw new Error('Mention at least one person.')
		return sock.sendStatus({ ...content, mentions: jids }, { statusJidList: jids, ...opts })
	}

	/** Mark someone's status as viewed. key = the status message key. */
	const viewStatus = async (key: { remoteJid?: string | null; id?: string | null; participant?: string | null }) =>
		sock.readMessages([key])

	/** React to someone's status with an emoji. */
	const reactToStatus = async (
		key: { remoteJid?: string | null; id?: string | null; participant?: string | null },
		emoji: string
	) => {
		const author = key.participant || key.remoteJid
		return sock.sendMessage(
			'status@broadcast',
			{ react: { text: emoji, key } },
			{ statusJidList: [author, ownJid()].filter(Boolean) }
		)
	}

	return {
		postTextStatus,
		postMediaStatus,
		postStatusWithMentions,
		viewStatus,
		reactToStatus
	}
}
