/**
 * Group status: post a status that lives inside a group (uses the socket's own sendGroupStatus).
 */
import type { AnySock } from './shared'

/* eslint-disable @typescript-eslint/no-explicit-any */

export const makeGroupStatus = (sock: AnySock) => {
	/** text status inside a group. options: { backgroundColor, font } */
	const postGroupTextStatus = (
		groupJid: string,
		text: string,
		options: { backgroundColor?: string; font?: number } = {}
	) => sock.sendGroupStatus(groupJid, { text }, options)

	/** image / video / audio status inside a group, e.g. { image: buffer, caption: 'hi' } */
	const postGroupMediaStatus = (groupJid: string, media: Record<string, unknown>) =>
		sock.sendGroupStatus(groupJid, media as any)

	/** delete (revoke) a group status you posted. key = the status message key */
	const deleteGroupStatus = (groupJid: string, key: { id?: string | null; participant?: string | null }) =>
		sock.sendMessage(groupJid, {
			delete: { remoteJid: groupJid, fromMe: true, id: key.id, participant: key.participant }
		})

	/** is this incoming message a status posted inside a group? returns who posted it, or null */
	const groupStatusInfo = (msg: { key: any; message?: any }) => {
		const m = msg?.message
		if (!m?.groupStatusMessageV2 && !m?.groupStatusMessage) return null
		return {
			groupJid: msg.key.remoteJid as string,
			sender: (msg.key.participant || msg.key.remoteJid) as string,
			key: msg.key
		}
	}

	return { postGroupTextStatus, postGroupMediaStatus, deleteGroupStatus, groupStatusInfo }
}
