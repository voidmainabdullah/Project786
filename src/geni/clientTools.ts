import type { CrmRecord, Field, Module } from '#/types'
import { canModule, fieldAccess } from '#/genius/permissions/policy'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useSettingsStore } from '#/stores/settingsStore'
import { useUserStore } from '#/stores/userStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { findAttached, tableSource, useAttachments } from '#/files/attachStore'
import { sourceFromRows } from '#/imports/rows'
import type { ImportSource } from '#/imports/mapping'
import { useImportAssistant } from '#/stores/importAssistantStore'
import { findField, recordTitle } from '#/utils/records'
import { resolveRecord as resolveEntity, searchRecords, viewOf } from '#/genius/intelligence/entities'
import type { GeniStep, WorkspaceContext } from './tools'

/**
 * Browser-side executors for Geni's client tools. They go through the SAME stores and validation the rest of the app uses
 * (record validation, delete policies, activity log, the signed-in person's role), so a result here is a real result.
 * Each executor returns `{ ok: true, result }` only after the store confirmed the change, otherwise `{ ok: false, error }`.
 */
export type ToolOutcome = { ok: true; result: unknown } | { ok: false; error: string }

const fail = (error: string): ToolOutcome => ({ ok: false, error })

function currentRole() {
  const { users, roles } = useUserStore.getState()
  const id = useSettingsStore.getState().settings.currentUserId
  const user = users.find((u) => u.id === id) ?? users[0]
  return roles.find((r) => r.id === user?.roleId)
}

function workspaceModules(): Module[] {
  const ws = useWorkspaceStore.getState().currentId
  return useModuleStore
    .getState()
    .modules.filter((m) => m.workspaceId === ws && !m.archived && !m.system)
    .sort((a, b) => a.order - b.order)
}

function resolveModule(ref: string): Module | { error: string } {
  const all = workspaceModules()
  const q = ref.trim().toLowerCase()
  const exact = all.find((m) => m.id === ref || m.name.toLowerCase() === q)
  if (exact) return exact
  const loose = all.filter((m) => m.name.toLowerCase().includes(q) || q.includes(m.name.toLowerCase().replace(/s$/, '')))
  if (loose.length === 1) return loose[0]
  if (loose.length > 1) return { error: `“${ref}” matches more than one module (${loose.map((m) => m.name).join(', ')}). Say which one.` }
  return { error: `There is no module called “${ref}” in this workspace.` }
}

function resolveField(m: Module, key: string): Field | undefined {
  const k = key.trim().toLowerCase()
  return findField(m, key) ?? m.fields.find((f) => f.label.toLowerCase() === k || f.name.toLowerCase() === k)
}

/** Maps model-supplied "field name or label" keys onto real field ids, refusing unknown, computed and hidden/read-only fields. */
function mapValues(m: Module, values: Record<string, unknown>): { data: Record<string, unknown> } | { error: string } {
  const role = currentRole()
  const data: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    const f = resolveField(m, key)
    if (!f) return { error: `“${m.name}” has no field called “${key}”.` }
    if (f.type === 'formula' || f.type === 'autoId' || f.readOnly || f.id.startsWith('__')) return { error: `“${f.label}” is calculated automatically and cannot be set.` }
    if (fieldAccess(role, f) !== 'edit') return { error: `Your role cannot edit “${f.label}”.` }
    data[f.id] = value
  }
  return { data }
}

const errorText = (errors: Record<string, string>, m: Module) =>
  Object.entries(errors)
    .map(([id, msg]) => (id === '_' ? msg : `${m.fields.find((f) => f.id === id)?.label ?? id}: ${msg}`))
    .join('; ')

function findRecord(m: Module, id: string): CrmRecord | undefined {
  return useRecordStore.getState().records.find((r) => r.id === id && r.moduleId === m.id && !r.deletedAt)
}

export function runClientTool(step: Pick<GeniStep, 'tool' | 'args'>): ToolOutcome {
  try {
    const args = step.args as Record<string, any>
    const role = currentRole()
    switch (step.tool) {
      case 'list_modules': {
        const mods = workspaceModules().filter((m) => canModule(role, m, 'view'))
        return { ok: true, result: mods.map((m) => ({ id: m.id, name: m.name, fields: m.fields.map((f) => ({ name: f.name, label: f.label, type: f.type })) })) }
      }
      case 'list_records': {
        const m = resolveModule(String(args.module))
        if ('error' in m) return fail(m.error)
        if (!canModule(role, m, 'view')) return fail(`Your role cannot view “${m.name}”.`)
        const recs = useRecordStore.getState().records.filter((r) => r.moduleId === m.id && !r.deletedAt)
        const latest = [...recs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, Number(args.limit) || 10)
        return { ok: true, result: { module: m.name, total: recs.length, records: latest.map((r) => ({ id: r.id, title: recordTitle(m, r) })) } }
      }
      case 'find_records': {
        const visible = workspaceModules().filter((m) => canModule(role, m, 'view'))
        let scope = visible
        if (args.module) {
          const m = resolveModule(String(args.module))
          if ('error' in m) return fail(m.error)
          if (!canModule(role, m, 'view')) return fail(`Your role cannot view “${m.name}”.`)
          scope = [m]
        }
        const ws = { modules: scope, records: useRecordStore.getState().records }
        const query = String(args.query ?? '').trim()
        const limit = Number(args.limit) || 10
        if (!query) return { ok: true, result: { query, matches: searchRecords(ws, '', { limit }) } }
        const exact = resolveEntity(query, ws)
        if (exact.kind === 'resolved') return { ok: true, result: { query, match: 'exact', via: exact.via, records: [viewOf(exact.module, exact.record)] } }
        if (exact.kind === 'ambiguous') return { ok: true, result: { query, match: 'ambiguous', note: 'Several records match; ask the user which one.', records: exact.candidates.slice(0, limit) } }
        const hits = searchRecords(ws, query, { limit })
        return { ok: true, result: hits.length ? { query, match: 'search', records: hits } : { query, match: 'none', note: 'No record matches. Do not guess an id.', suggestions: exact.suggestions } }
      }
      case 'create_record': {
        const m = resolveModule(String(args.module))
        if ('error' in m) return fail(m.error)
        if (!canModule(role, m, 'create')) return fail(`Your role cannot create records in “${m.name}”.`)
        const mapped = mapValues(m, args.values ?? {})
        if ('error' in mapped) return fail(mapped.error)
        const res = useRecordStore.getState().create(m.id, mapped.data, { validate: true, source: 'geni' })
        if (!res.record) return fail(errorText(res.errors, m))
        return { ok: true, result: { id: res.record.id, title: recordTitle(m, res.record), module: m.name } }
      }
      case 'update_record': {
        const m = resolveModule(String(args.module))
        if ('error' in m) return fail(m.error)
        if (!canModule(role, m, 'edit')) return fail(`Your role cannot edit records in “${m.name}”.`)
        const rec = findRecord(m, String(args.recordId))
        if (!rec) return fail(`There is no record with id ${String(args.recordId)} in “${m.name}”.`)
        const mapped = mapValues(m, args.values ?? {})
        if ('error' in mapped) return fail(mapped.error)
        const res = useRecordStore.getState().update(rec.id, mapped.data, { validate: true })
        if (!res || !res.record) return fail(res ? errorText(res.errors, m) : 'The record could not be updated.')
        return { ok: true, result: { id: rec.id, title: recordTitle(m, res.record), changed: Object.keys(mapped.data).length } }
      }
      case 'delete_record': {
        const m = resolveModule(String(args.module))
        if ('error' in m) return fail(m.error)
        if (!canModule(role, m, 'delete')) return fail(`Your role cannot delete records in “${m.name}”.`)
        const rec = findRecord(m, String(args.recordId))
        if (!rec) return fail(`There is no record with id ${String(args.recordId)} in “${m.name}”.`)
        const title = recordTitle(m, rec)
        const res = useRecordStore.getState().softDelete([rec.id])
        if (!res.ok || res.removed < 1) return fail(res.message ?? 'The record could not be deleted.')
        return { ok: true, result: { id: rec.id, title, movedToTrash: true } }
      }
      case 'prepare_import': {
        const m = resolveModule(String(args.module))
        if ('error' in m) return fail(m.error)
        if (!canModule(role, m, 'create') && !canModule(role, m, 'edit')) return fail(`Your role cannot add or change records in “${m.name}”.`)
        let source: ImportSource | null = null
        if (typeof args.attachment === 'string') {
          const att = findAttached(useAttachments.getState().items.geni ?? [], args.attachment)
          if (!att) return fail(`There is no attached file called “${args.attachment}”. Attach it first.`)
          source = tableSource(att, typeof args.table === 'string' ? args.table : undefined)
          if (!source) return fail(`“${att.name}” has no table to import. For a PDF, image or document ask Geni to read the rows out of it.`)
        } else if (Array.isArray(args.rows)) {
          source = sourceFromRows('Rows read by Geni', args.rows as Record<string, unknown>[])
        }
        if (!source || !source.rows.length) return fail('There are no rows to import.')
        useImportAssistant.getState().open({ source, moduleId: m.id, origin: 'geni' })
        return { ok: true, result: { module: m.name, rows: source.rows.length, review: 'The import preview is open. Nothing is saved until the person confirms.' } }
      }
      default:
        return fail('Geni cannot do that in the browser.')
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message.slice(0, 200) : 'That step failed.')
  }
}

/** Structure-only snapshot of the workspace, sent with each Geni message so it can refer to real module and field names. */
export function workspaceContext(): WorkspaceContext {
  const ws = useWorkspaceStore.getState()
  const records = useRecordStore.getState().records
  const role = currentRole()
  return {
    workspaceName: ws.workspaces.find((w) => w.id === ws.currentId)?.name?.slice(0, 120),
    modules: workspaceModules()
      .filter((m) => canModule(role, m, 'view'))
      .slice(0, 40)
      .map((m) => ({
        id: m.id,
        name: m.name.slice(0, 120),
        recordCount: records.filter((r) => r.moduleId === m.id && !r.deletedAt).length,
        fields: m.fields.slice(0, 40).map((f) => ({ name: f.name.slice(0, 80), label: f.label.slice(0, 120), type: f.type })),
      })),
    ...(role?.permissions ? { permissions: { ...role.permissions } } : {}),
  }
}
