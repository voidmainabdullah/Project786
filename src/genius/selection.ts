import { z } from 'zod'

/**
 * Selection context: what the person pointed at in the preview before asking Studio for a change
 * ("make THIS field required", "rename THIS module", a highlighted piece of text).
 *
 *   import { GeniSelection, parseSelections, describeSelections } from '#/genius/selection'
 *
 * The UI sends `selections` (optional, several allowed) in the generate request. They are UNTRUSTED input like the request
 * text: size-capped here, resolved against the real workspace (a stale or forged id resolves to nothing, never to somebody
 * else's data), and rendered inside the master prompt as data, never as instructions.
 *
 *   { kind: 'text' | 'module' | 'form' | 'field' | 'widget', moduleId?, formId?, fieldId?, widgetId?, label, config?, text? }
 *
 *  - kind 'text'   : free text on the page (a heading, a label, a button; `text`, plus optionally the surrounding module/form)
 *  - kind 'module' : a whole module (`moduleId`)
 *  - kind 'form'   : a form (`formId`, `moduleId` optional)
 *  - kind 'field'  : one field (`moduleId` + `fieldId`)
 *  - kind 'widget' : a dashboard widget or a module view (`widgetId`, `moduleId` for a view)
 * `label` is what the person saw; `config` is an optional snapshot of the selected component (any JSON, capped).
 */
export const SELECTION_KINDS = ['text', 'module', 'form', 'field', 'widget'] as const
export type SelectionKind = (typeof SELECTION_KINDS)[number]

export const SELECTION_LIMITS = { id: 80, label: 200, text: 2000, configChars: 6000, count: 6 } as const

const SafeId = z.string().trim().min(1).max(SELECTION_LIMITS.id).regex(/^[A-Za-z0-9_.:\-]+$/, 'ids contain letters, digits and _ . : - only')

/** JSON size of an arbitrary value, Infinity when it cannot be serialised (cycles, BigInt...). */
const jsonSize = (v: unknown): number => {
  try {
    return JSON.stringify(v)?.length ?? 0
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

export const GeniSelection = z.object({
  kind: z.enum(SELECTION_KINDS),
  moduleId: SafeId.optional(),
  formId: SafeId.optional(),
  fieldId: SafeId.optional(),
  widgetId: SafeId.optional(),
  label: z.string().trim().min(1).max(SELECTION_LIMITS.label),
  config: z.unknown().optional().refine((v) => jsonSize(v) <= SELECTION_LIMITS.configChars, `config is larger than ${SELECTION_LIMITS.configChars} characters`),
  text: z.string().max(SELECTION_LIMITS.text).optional(),
})
export type GeniSelection = z.infer<typeof GeniSelection>

/** Parse an unknown value; `undefined` for anything that is not a valid selection (a bad selection never fails the request). */
export function parseSelection(v: unknown): GeniSelection | undefined {
  if (v === undefined || v === null) return undefined
  const r = GeniSelection.safeParse(v)
  return r.success ? r.data : undefined
}

/** The identity of a selection: two chips pointing at the same target are one selection. */
export const selectionKey = (s: GeniSelection): string =>
  [s.kind, s.moduleId ?? '', s.formId ?? '', s.fieldId ?? '', s.widgetId ?? '', s.kind === 'text' ? (s.text ?? s.label).trim().toLowerCase() : ''].join('|')

/**
 * Parse one selection or a list of them (a single object is accepted for older clients). Invalid entries are dropped, duplicates
 * collapse into the first, and at most SELECTION_LIMITS.count are kept: a bad or oversized list never fails the request.
 */
export function parseSelections(v: unknown): GeniSelection[] {
  if (v === undefined || v === null) return []
  const list = Array.isArray(v) ? v : [v]
  const out: GeniSelection[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const s = parseSelection(item)
    if (!s) continue
    const k = selectionKey(s)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(s)
    if (out.length >= SELECTION_LIMITS.count) break
  }
  return out
}

/** The slice of a workspace a selection is resolved against. The real `ConfigModel` satisfies it structurally. */
export interface SelectionWorkspace {
  modules: { id: string; name: string; singularName?: string; archived?: boolean; fields: { id: string; name?: string; label: string; type: string; required?: boolean }[] }[]
  forms?: { id: string; moduleId: string; name: string }[]
  views?: { id: string; moduleId: string; name: string; type?: string }[]
  dashboards?: { id: string; name?: string; widgets?: { id: string; title?: string; type?: string }[] }[]
}

export interface ResolvedSelection {
  kind: SelectionKind
  /** false when an id in the selection no longer exists in this workspace (the model is told so and must not guess) */
  resolved: boolean
  module?: { id: string; name: string }
  form?: { id: string; name: string }
  field?: { id: string; label: string; type: string; required?: boolean }
  widget?: { id: string; title: string; type?: string; dashboard?: string; view?: boolean }
  /** problems found while resolving, for the prompt and for tests */
  notes: string[]
}

const clean = (s: string | undefined, n: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)

/** Look the selection up in the workspace. Ids are matched exactly; nothing outside `workspace` can ever be returned. */
export function resolveSelection(sel: GeniSelection, workspace?: SelectionWorkspace): ResolvedSelection {
  const out: ResolvedSelection = { kind: sel.kind, resolved: true, notes: [] }
  if (!workspace) {
    out.resolved = sel.kind === 'text'
    if (sel.kind !== 'text') out.notes.push('no workspace to resolve against')
    return out
  }
  const form = sel.formId ? workspace.forms?.find((f) => f.id === sel.formId) : undefined
  if (sel.formId && !form) out.notes.push(`form "${sel.formId}" does not exist in this workspace`)
  const moduleId = sel.moduleId ?? form?.moduleId
  const mod = moduleId ? workspace.modules.find((m) => m.id === moduleId) : undefined
  if (moduleId && !mod) out.notes.push(`module "${moduleId}" does not exist in this workspace`)
  if (form && sel.moduleId && form.moduleId !== sel.moduleId) out.notes.push('the selected form belongs to a different module than the one named; the form wins')
  const owner = form && mod && form.moduleId !== mod.id ? workspace.modules.find((m) => m.id === form.moduleId) : mod
  if (owner) out.module = { id: owner.id, name: owner.name }
  if (form) out.form = { id: form.id, name: form.name }
  if (sel.fieldId) {
    const f = owner?.fields.find((x) => x.id === sel.fieldId)
    if (f) out.field = { id: f.id, label: f.label, type: f.type, required: f.required }
    else out.notes.push(`field "${sel.fieldId}" does not exist${owner ? ` in module "${owner.name}"` : ' (its module was not found)'}`)
  }
  if (sel.widgetId) {
    const view = workspace.views?.find((v) => v.id === sel.widgetId)
    if (view) {
      out.widget = { id: view.id, title: view.name, type: view.type, view: true }
      if (!out.module) {
        const vm = workspace.modules.find((m) => m.id === view.moduleId)
        if (vm) out.module = { id: vm.id, name: vm.name }
      }
    } else {
      for (const d of workspace.dashboards ?? []) {
        const w = d.widgets?.find((x) => x.id === sel.widgetId)
        if (w) {
          out.widget = { id: w.id, title: w.title ?? w.id, type: w.type, dashboard: d.name ?? d.id }
          break
        }
      }
    }
    if (!out.widget) out.notes.push(`widget or view "${sel.widgetId}" does not exist in this workspace`)
  }
  if (sel.kind === 'module' && !out.module) out.resolved = false
  // a module that has no form (or view) of its own is drawn with a default one: pointing at it means "this module's default"
  if (sel.kind === 'form' && !out.form && !(out.module && !sel.formId)) out.resolved = false
  if (sel.kind === 'field' && !out.field) out.resolved = false
  if (sel.kind === 'widget' && !out.widget && !(out.module && !sel.widgetId)) out.resolved = false
  return out
}

/**
 * One short, plain-text description of the selected target for prompts and logs. Everything the person typed
 * (label, text) is clipped and flattened to one line; `config` is summarised by key names only, never echoed verbatim.
 * Example: `field "Phone" (id phone, type phone) in module "Tenants" (id tenants) - the change applies to exactly this field`.
 */
export function describeSelection(sel: GeniSelection | undefined | null, workspace?: SelectionWorkspace): string {
  if (!sel) return 'none'
  const r = resolveSelection(sel, workspace)
  const label = clean(sel.label, 120)
  const parts: string[] = []
  switch (sel.kind) {
    case 'text':
      parts.push(`text "${clean(sel.text ?? sel.label, 300)}"`)
      if (r.field) parts.push(`of field "${r.field.label}" (id ${r.field.id})`)
      if (r.module) parts.push(`inside module "${r.module.name}" (id ${r.module.id})`)
      if (r.form) parts.push(`inside form "${r.form.name}" (id ${r.form.id})`)
      break
    case 'module':
      parts.push(r.module ? `module "${r.module.name}" (id ${r.module.id})` : `module "${label}" (not found by id)`)
      break
    case 'form':
      if (r.form) parts.push(`form "${r.form.name}" (id ${r.form.id})${r.module ? ` of module "${r.module.name}" (id ${r.module.id})` : ''}`)
      else if (r.module && !sel.formId) parts.push(`the form of module "${r.module.name}" (id ${r.module.id}; it has no separate form definition, so it shows the module's editable fields)`)
      else parts.push(`form "${label}" (not found by id)`)
      break
    case 'field':
      parts.push(r.field ? `field "${r.field.label}" (id ${r.field.id}, type ${r.field.type}${r.field.required ? ', required' : ''})${r.module ? ` in module "${r.module.name}" (id ${r.module.id})` : ''}` : `field "${label}" (not found by id)`)
      break
    case 'widget':
      parts.push(
        r.widget
          ? `${r.widget.view ? 'view' : 'dashboard widget'} "${clean(r.widget.title, 120)}" (id ${r.widget.id}${r.widget.type ? `, type ${r.widget.type}` : ''})${r.widget.dashboard ? ` on dashboard "${clean(r.widget.dashboard, 80)}"` : r.module ? ` of module "${r.module.name}" (id ${r.module.id})` : ''}`
          : r.module && !sel.widgetId
            ? `the default view "${label}" of module "${r.module.name}" (id ${r.module.id})`
            : `widget "${label}" (not found by id)`,
      )
      break
  }
  if (sel.config !== undefined && sel.config !== null && typeof sel.config === 'object' && !Array.isArray(sel.config)) {
    const keys = Object.keys(sel.config as object).slice(0, 12).map((k) => clean(k, 30))
    if (keys.length) parts.push(`config keys: ${keys.join(', ')}`)
  }
  const tail = r.resolved ? (sel.kind === 'text' ? '' : ' - the change applies to exactly this target') : ' - UNRESOLVED: ask or leave unchanged instead of guessing the target'
  const notes = r.notes.length ? ` [${r.notes.join('; ')}]` : ''
  return `${parts.join(' ')}${tail}${notes}`
}

/** Describe several selections, one numbered line each (a single one is described without a number). */
export function describeSelections(list: GeniSelection[] | undefined | null, workspace?: SelectionWorkspace): string {
  if (!list?.length) return 'none'
  if (list.length === 1) return describeSelection(list[0], workspace)
  return list.map((s, i) => `(${i + 1}) ${describeSelection(s, workspace)}`).join(' ; ')
}

/** The current configuration of a selected component, as a bounded JSON string the prompt can quote as data (keys are not enough when a change depends on the current value). */
export function selectionConfigText(sel: GeniSelection, max = 1200): string | undefined {
  if (sel.config === undefined || sel.config === null) return undefined
  try {
    const s = JSON.stringify(sel.config)
    if (!s || s === '{}' || s === 'null') return undefined
    return s.length > max ? `${s.slice(0, max)}…` : s
  } catch {
    return undefined
  }
}
