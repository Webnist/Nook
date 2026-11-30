import { z } from 'zod';
import { id, name, color, hours, hostName, settingsSchema, spaceImage } from './model';
const urlItem = z.object({ title: z.string().max(500), url: z.string().max(8192) }).strict();
/** Arc sidebar data after parsing in the panel; the worker validates and filters it again. */
export const arcImportSchema = z.object({
  spaces: z.array(z.object({ name, icon: z.string().max(8), color, pins: z.array(urlItem).max(5000), folders: z.array(z.object({ name, pins: z.array(urlItem).max(5000) }).strict()).max(1000) }).strict()).max(99),
  favorites: z.array(urlItem).max(100),
}).strict();
export type ArcImport = z.infer<typeof arcImportSchema>;
/** A row of the panel: an open tab record, or a pin (opened first when it has no tab). */
export const itemRef = z.object({ kind: z.enum(['tabs', 'pins']), id }).strict();
export type ItemRef = z.infer<typeof itemRef>;
export const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('get') }).strict(),
  z.object({ type: z.literal('switch'), spaceId: id }).strict(),
  z.object({ type: z.literal('step'), delta: z.union([z.literal(-1), z.literal(1)]) }).strict(),
  z.object({ type: z.literal('space-save'), id: id.optional(), name, color, icon: z.string().max(8), image: spaceImage.nullable().optional(), archiveHours: hours.nullable() }).strict(),
  z.object({ type: z.literal('split'), id, withId: id }).strict(),
  z.object({ type: z.literal('split-items'), items: z.tuple([itemRef, itemRef]) }).strict(),
  z.object({ type: z.literal('unsplit'), id }).strict(),
  z.object({ type: z.literal('space-delete'), id, target: id }).strict(),
  z.object({ type: z.literal('reorder'), kind: z.enum(['spaces', 'folders', 'pins', 'tabs', 'favorites']), id, delta: z.union([z.literal(-1), z.literal(1)]) }).strict(),
  z.object({ type: z.literal('folder-save'), id: id.optional(), spaceId: id, name, kind: z.enum(['folder', 'group']), color, collapsed: z.boolean() }).strict(),
  z.object({ type: z.literal('folder-delete'), id }).strict(),
  z.object({ type: z.literal('move'), kind: z.enum(['tabs', 'pins']), id, spaceId: id, folderId: id.optional() }).strict(),
  /** Drag and drop: move into a Space/folder and put it before/after targetId (end when absent). asPin pins a dragged tab. */
  z.object({ type: z.literal('place'), kind: z.enum(['tabs', 'pins']), id, spaceId: id, folderId: id.optional(), targetId: id.optional(), after: z.boolean(), asPin: z.literal(true).optional() }).strict(),
  z.object({ type: z.literal('position'), kind: z.enum(['spaces', 'folders', 'favorites']), id, targetId: id, after: z.boolean() }).strict(),
  z.object({ type: z.literal('protect'), id, value: z.boolean() }).strict(),
  z.object({ type: z.literal('pin'), id }).strict(),
  z.object({ type: z.literal('unpin'), id }).strict(),
  z.object({ type: z.literal('open-pin'), id }).strict(),
  /** Arc-style pinned tabs: go back to the pinned URL, or make the current page the pinned one. */
  z.object({ type: z.literal('pin-reset'), id }).strict(),
  z.object({ type: z.literal('pin-update'), id }).strict(),
  z.object({ type: z.literal('favorite-reset'), id }).strict(),
  z.object({ type: z.literal('favorite-update'), id }).strict(),
  z.object({ type: z.literal('favorite'), id }).strict(),
  z.object({ type: z.literal('unfavorite'), id }).strict(),
  z.object({ type: z.literal('open-favorite'), id }).strict(),
  z.object({ type: z.literal('arc-import'), data: arcImportSchema }).strict(),
  z.object({ type: z.literal('activate'), id }).strict(),
  z.object({ type: z.literal('new-tab'), spaceId: id }).strict(),
  z.object({ type: z.literal('archive'), id, expectedUrl: z.string().max(8192), confirmed: z.literal(true) }).strict(),
  z.object({ type: z.literal('archive-candidates'), items: z.array(z.object({ id, expectedUrl: z.string().max(8192) }).strict()).min(1).max(100), confirmed: z.literal(true) }).strict(),
  z.object({ type: z.literal('snooze-candidates'), ids: z.array(id).min(1).max(20000) }).strict(),
  z.object({ type: z.literal('pin-candidates'), ids: z.array(id).min(1).max(20000) }).strict(),
  z.object({ type: z.literal('archive-resolve'), id, confirmed: z.literal(true) }).strict(),
  z.object({ type: z.literal('restore'), ids: z.array(id).min(1).max(100) }).strict(),
  z.object({ type: z.literal('archive-delete'), ids: z.array(id).max(5000) }).strict(),
  z.object({ type: z.literal('settings'), value: settingsSchema }).strict(),
  z.object({ type: z.literal('export'), includeArchive: z.boolean() }).strict(),
  z.object({ type: z.literal('import'), json: z.string().max(4_000_000) }).strict(),
  z.object({ type: z.literal('relink'), oldId: id, liveId: id }).strict(),
  z.object({ type: z.literal('forget'), id }).strict(),
  z.object({ type: z.literal('discard-space'), spaceId: id }).strict(),
  z.object({ type: z.literal('close-space'), spaceId: id, confirmed: z.literal(true) }).strict(),
  z.object({ type: z.literal('open-parked'), id }).strict(),
  z.object({ type: z.literal('keep-awake'), id, value: z.boolean() }).strict(),
  z.object({ type: z.literal('pin-keep-awake'), id, value: z.boolean() }).strict(),
  z.object({ type: z.literal('keep-awake-host'), host: hostName, value: z.boolean() }).strict(),
  z.object({ type: z.literal('reset'), confirmed: z.literal(true) }).strict(),
]);
export type Command = z.infer<typeof commandSchema>;
