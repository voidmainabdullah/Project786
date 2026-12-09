import type { DetailLine, DiffRow, TraceNode } from '#/components/ui/ai-agent-response'
import type { GeniStep } from './tools'

/**
 * Turns Geni's recorded task events into activity-rail nodes. Every node comes from something that really happened:
 * the planning request (its measured duration and the model's own plan text), files the server read for the turn, and
 * each task step with its real status, arguments, result or error. Nothing here is invented or replayed on a timer.
 */

export const GENI_TOOL_LABELS: Record<string, string> = {
  list_modules: 'List modules',
  list_records: 'List records',
  create_record: 'Create record',
  update_record: 'Update record',
  delete_record: 'Delete record',
  prepare_import: 'Import preview',
  get_credit_balance: 'Credit balance',
  get_storage_usage: 'Storage usage',
  list_files: 'List files',
}

const MAX_LINES = 24

export function stepStatus(s: Pick<GeniStep, 'status'>): NonNullable<TraceNode['status']> {
  switch (s.status) {
    case 'succeeded':
    case 'skipped':
      return 'completed'
    case 'failed':
      return 'failed'
    case 'ready':
    case 'running':
      return 'running'
    default:
      return 'pending'
  }
}

const str = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))
const short = (v: unknown, n = 80) => {
  const t = str(v).replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

function formatBytes(n: unknown): string {
  const b = Number(n)
  if (!Number.isFinite(b)) return str(n)
  if (b < 1024) return `${b} B`
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(1)} KB`
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} MB`
  return `${(b / 1024 ** 3).toFixed(2)} GB`
}

/** key: value lines for a plain result object (server tools), capped */
function objectLines(obj: unknown): DetailLine[] {
  if (!obj || typeof obj !== 'object') return obj === undefined ? [] : [{ text: short(obj, 200) }]
  if (Array.isArray(obj)) return obj.slice(0, MAX_LINES).map((x) => ({ text: short(x, 200) }))
  return Object.entries(obj as Record<string, unknown>).slice(0, MAX_LINES).map(([k, v]) => ({ text: `${k.replace(/_/g, ' ')}: ${/bytes?$/.test(k) ? formatBytes(v) : short(v, 160)}` }))
}

function valueRows(values: unknown, type: 'add' | 'del'): DiffRow[] {
  if (!values || typeof values !== 'object') return []
  return Object.entries(values as Record<string, unknown>).slice(0, 40).map(([k, v], i) => ({ type, text: `${k}: ${short(v, 120)}`, old: type === 'del' ? i + 1 : null, cur: type === 'add' ? i + 1 : null }))
}

/** One task step -> one rail chip, with the detail the step really produced. */
export function stepToNode(s: GeniStep): TraceNode {
  const args = (s.args ?? {}) as Record<string, any>
  const result = s.result as any
  const node: TraceNode = { id: s.id, type: 'tool', toolName: s.tool, primary: GENI_TOOL_LABELS[s.tool] ?? s.tool.replace(/_/g, ' '), status: stepStatus(s) }
  const details: DetailLine[] = []
  switch (s.tool) {
    case 'list_modules': {
      const mods = Array.isArray(result) ? result : []
      node.secondary = s.status === 'succeeded' ? `${mods.length} module${mods.length === 1 ? '' : 's'}` : undefined
      for (const m of mods.slice(0, MAX_LINES)) details.push({ text: `${m.name} · ${Array.isArray(m.fields) ? m.fields.length : 0} fields` })
      break
    }
    case 'list_records': {
      node.secondary = args.module ? String(args.module) : undefined
      if (result && Array.isArray(result.records)) {
        details.push({ text: `${result.total} record${result.total === 1 ? '' : 's'} in ${result.module}`, tone: 'muted' })
        for (const r of result.records.slice(0, MAX_LINES - 1)) details.push({ text: `• ${short(r.title, 100)}` })
      }
      break
    }
    case 'create_record':
    case 'update_record': {
      node.secondary = result?.title ? short(result.title, 60) : args.module ? String(args.module) : undefined
      const rows = valueRows(args.values, 'add')
      if (rows.length) {
        node.diffRows = rows
        node.diffFile = `${args.module ?? 'record'}${result?.title ? ` › ${short(result.title, 60)}` : args.recordId ? ` › ${args.recordId}` : ''}`
        node.add = rows.length
      }
      break
    }
    case 'delete_record': {
      node.secondary = result?.title ? short(result.title, 60) : args.module ? String(args.module) : undefined
      node.diffRows = [{ type: 'del', old: 1, cur: null, text: `${args.module ?? 'record'} › ${result?.title ? short(result.title, 80) : (args.recordId ?? '')}` }]
      node.diffFile = String(args.module ?? 'record')
      node.del = 1
      if (s.status === 'succeeded' && result?.movedToTrash) details.push({ text: 'Moved to the trash; it can be restored from there.', tone: 'muted' })
      break
    }
    case 'prepare_import': {
      node.secondary = args.attachment ? String(args.attachment) : args.module ? String(args.module) : undefined
      if (result) {
        details.push({ text: `${result.rows} row${result.rows === 1 ? '' : 's'} into ${result.module}` })
        if (result.review) details.push({ text: String(result.review), tone: 'muted' })
      }
      break
    }
    case 'list_files': {
      const files = Array.isArray(result) ? result : []
      node.secondary = s.status === 'succeeded' ? `${files.length} file${files.length === 1 ? '' : 's'}` : undefined
      for (const f of files.slice(0, MAX_LINES)) details.push({ text: `${short(f.name, 80)} · ${formatBytes(f.size_bytes)}` })
      break
    }
    default:
      details.push(...objectLines(result))
  }
  if (s.status === 'awaiting_confirmation') details.push({ text: 'Waiting for your confirmation before it runs.', tone: 'muted' })
  if (s.status === 'skipped') details.push({ text: 'Not done: you did not confirm it.', tone: 'muted' })
  if (s.status === 'failed' && s.error) details.push({ text: s.error, tone: 'error' })
  if (details.length) node.details = details
  return node
}

/** sentences of the model's plan text, for the thought block */
export function planSentences(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=[A-Z“"(])/))
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 40)
}

export interface TraceInput {
  /** the assistant message that carried the plan (its text is the model's own reasoning for the turn) */
  planText?: string
  steps: GeniStep[]
  /** files attached to the user message this reply answers */
  attachments?: { name: string; kind?: string }[]
  /** measured wall time of the planning request, when this browser sent it */
  planMs?: number
  /** the planning request is still in flight */
  planning?: boolean
}

export function buildTrace({ planText, steps, attachments = [], planMs, planning }: TraceInput): TraceNode[] {
  const nodes: TraceNode[] = []
  const sentences = planText ? planSentences(planText) : []
  if (planning || sentences.length || planMs !== undefined) {
    nodes.push({ id: 'thought', type: 'reasoning', sentences, durationSeconds: planMs !== undefined ? planMs / 1000 : 0, status: planning ? 'running' : 'completed' })
  }
  attachments.forEach((a, i) => nodes.push({ id: `file${i}`, type: 'tool', toolName: 'read_file', args: { path: a.name }, secondary: a.name, status: planning ? 'running' : 'completed' }))
  for (const s of steps) nodes.push(stepToNode(s))
  return nodes
}

/**
 * A stored plan keeps the statuses it had when it was planned. The outcome message written when the task closed lists every
 * step with its recorded result (`✓ summary`, `✗ summary — error`, `– summary (not done…)`), so a reloaded conversation
 * takes each step's final status from there. Steps with no matching line keep their stored status.
 */
export function reconcileSteps(steps: GeniStep[], outcomeText: string | undefined): GeniStep[] {
  if (!outcomeText) return steps
  const lines = outcomeText.split('\n').slice(1)
  return steps.map((s) => {
    const line = lines.find((l) => l.slice(2).startsWith(s.summary))
    if (!line) return s
    if (line.startsWith('✓')) return { ...s, status: 'succeeded' }
    if (line.startsWith('✗')) {
      const err = line.slice(2 + s.summary.length).replace(/^\s*—\s*/, '').trim()
      return { ...s, status: 'failed', error: err || s.error }
    }
    if (line.startsWith('–')) return { ...s, status: 'skipped' }
    return s
  })
}

/** "created 2 records · listed 1 module · 1 failed" — the settled header of a Geni turn */
export function geniSummary(steps: GeniStep[], attachments = 0): string {
  const count = (pred: (s: GeniStep) => boolean) => steps.filter(pred).length
  const done = (tool: string) => count((s) => s.tool === tool && s.status === 'succeeded')
  const seg: string[] = []
  const p = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  if (attachments) seg.push(`read ${p(attachments, 'file', 'files')}`)
  if (done('create_record')) seg.push(`created ${p(done('create_record'), 'record', 'records')}`)
  if (done('update_record')) seg.push(`updated ${p(done('update_record'), 'record', 'records')}`)
  if (done('delete_record')) seg.push(`deleted ${p(done('delete_record'), 'record', 'records')}`)
  const looked = done('list_modules') + done('list_records') + done('list_files') + done('get_credit_balance') + done('get_storage_usage')
  if (looked) seg.push(`checked ${p(looked, 'source', 'sources')}`)
  if (done('prepare_import')) seg.push('prepared an import')
  const waiting = count((s) => s.status === 'awaiting_confirmation')
  if (waiting) seg.push(`${waiting} awaiting confirmation`)
  const skipped = count((s) => s.status === 'skipped')
  if (skipped) seg.push(`${skipped} skipped`)
  const failed = count((s) => s.status === 'failed')
  if (failed) seg.push(`${failed} failed`)
  return seg.join(' · ')
}
