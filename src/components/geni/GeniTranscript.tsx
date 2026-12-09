import { useMemo } from 'react'
import { Boxes, Check, CircleAlert, Coins, FilePen, FilePlus2, Files, HardDrive, List, Minus, Trash2, Upload } from 'lucide-react'
import { useGeni, type GeniMessage } from '#/geni/geniStore'
import type { GeniStep } from '#/geni/tools'
import { buildTrace, geniSummary, reconcileSteps } from '#/geni/geniTrace'
import { DEFAULT_TOOL_REGISTRY, Markdown, StreamingText, ThinkingState, type ToolDefinition } from '#/components/ui/ai-agent-response'
import { cn } from '#/utils/id'

export const GENI_TOOL_REGISTRY: Record<string, ToolDefinition> = {
  ...DEFAULT_TOOL_REGISTRY,
  list_modules: { name: 'list_modules', label: 'List modules', icon: Boxes },
  list_records: { name: 'list_records', label: 'List records', icon: List },
  create_record: { name: 'create_record', label: 'Create record', icon: FilePlus2 },
  update_record: { name: 'update_record', label: 'Update record', icon: FilePen },
  delete_record: { name: 'delete_record', label: 'Delete record', icon: Trash2 },
  prepare_import: { name: 'prepare_import', label: 'Import preview', icon: Upload },
  get_credit_balance: { name: 'get_credit_balance', label: 'Credit balance', icon: Coins },
  get_storage_usage: { name: 'get_storage_usage', label: 'Storage usage', icon: HardDrive },
  list_files: { name: 'list_files', label: 'List files', icon: Files },
}

/** messages that finished streaming once; a remount (history toggle, panel reopen) shows them whole */
const streamed = new Set<string>()

type Attachment = { name: string; kind?: string }
const attachmentsOf = (m: GeniMessage | undefined): Attachment[] => (m?.role === 'user' ? ((m.metadata?.attachments as Attachment[] | undefined) ?? []) : [])

function ReplyText({ id, text, live }: { id: string; text: string; live: boolean }) {
  if (!live || streamed.has(id)) return <Markdown text={text} className="text-[13.5px] leading-[21px]" />
  return <StreamingText text={text} speed={16} chunkSize={Math.max(2, Math.ceil(text.length / 160))} onComplete={() => streamed.add(id)} className="text-[13.5px] leading-[21px]" />
}

function UserBubble({ m }: { m: GeniMessage }) {
  const files = attachmentsOf(m)
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl bg-subtle px-3.5 py-2 text-[13.5px] leading-relaxed whitespace-pre-wrap text-fg">
        {files.length > 0 && <div className="mb-1 flex flex-wrap gap-1">{files.map((f, i) => <span key={`${f.name}-${i}`} className="max-w-full truncate rounded-md bg-app px-1.5 py-0.5 text-[11px] text-muted">📎 {f.name}</span>)}</div>}
        {m.content}
      </div>
    </div>
  )
}

function Confirm({ executionId, steps }: { executionId: string; steps: GeniStep[] }) {
  const busy = useGeni((s) => s.busy)
  const awaiting = steps.filter((s) => s.status === 'awaiting_confirmation')
  if (!awaiting.length) return null
  const { confirm, decline } = useGeni.getState()
  return (
    <div className="mt-1.5 ml-14 rounded-lg border border-danger/40 bg-surface p-2.5" role="alertdialog" aria-label="Confirm deletion">
      <p className="text-[13px] font-medium">Confirm before I continue</p>
      <ul className="mt-1 space-y-0.5 text-xs text-muted">{awaiting.map((s) => <li key={s.id}>• {s.summary}</li>)}</ul>
      <p className="mt-1 text-xs text-muted">This will delete {awaiting.length === 1 ? 'a record' : `${awaiting.length} records`}. It moves to the trash and can be restored from there.</p>
      <div className="mt-2 flex gap-2">
        <button type="button" disabled={busy} onClick={() => void confirm(executionId, awaiting.map((s) => s.id))} className="h-8 rounded-lg bg-danger px-3 text-[13px] font-medium text-white hover:brightness-110 disabled:opacity-50">Yes, delete</button>
        <button type="button" disabled={busy} onClick={() => void decline(executionId, awaiting.map((s) => s.id))} className="h-8 rounded-lg border border-line px-3 text-[13px] hover:bg-subtle disabled:opacity-50">Don’t delete</button>
      </div>
    </div>
  )
}

/** An assistant turn: the activity rail of what Geni did (live or settled), then its reply. */
function AssistantTurn({ m, prev, outcome }: { m: GeniMessage; prev?: GeniMessage; outcome?: GeniMessage }) {
  const executionId = m.metadata?.executionId as string | undefined
  const exec = useGeni((s) => (executionId ? s.executions[executionId] : undefined))
  const planMs = useGeni((s) => (executionId ? s.planMs[executionId] : undefined))
  const busy = useGeni((s) => s.busy)
  const live = useGeni((s) => !!s.live[m.id])
  const plan = Array.isArray(m.metadata?.plan) ? (m.metadata!.plan as GeniStep[]) : undefined
  const steps = useMemo(() => exec?.steps ?? reconcileSteps(plan ?? [], outcome?.content), [exec, plan, outcome])
  const files = attachmentsOf(prev)
  const isTask = steps.length > 0
  const nodes = useMemo(() => buildTrace({ planText: isTask ? m.content : undefined, steps, attachments: files, planMs }), [isTask, m.content, steps, files, planMs])
  const running = busy && steps.some((s) => s.status === 'ready' || s.status === 'running')
  const awaiting = steps.some((s) => s.status === 'awaiting_confirmation')
  const label = running ? undefined : geniSummary(steps, files.length) || (isTask ? 'Planned the task' : 'Thought it through')

  return (
    <div className="space-y-1">
      {nodes.length > 0 && <ThinkingState nodes={nodes} tools={GENI_TOOL_REGISTRY} working={running} workingLabel={label} defaultExpanded={awaiting ? true : undefined} />}
      {!isTask && m.content && <div className="pl-1"><ReplyText id={m.id} text={m.content} live={live} /></div>}
      {executionId && isTask && <Confirm executionId={executionId} steps={steps} />}
    </div>
  )
}

function OutcomeMessage({ m, compact }: { m: GeniMessage; compact: boolean }) {
  const executionId = m.metadata?.executionId as string | undefined
  const exec = useGeni((s) => (executionId ? s.executions[executionId] : undefined))
  const live = useGeni((s) => !!s.live[m.id])
  const ok = m.metadata?.outcome === 'succeeded'
  // the rail above already lists every step, so only the headline is repeated here
  const text = compact ? m.content.split('\n')[0] : m.content
  return (
    <div className={cn('flex items-start gap-2 pl-1', !ok && 'text-fg')}>
      <span className={cn('mt-[3px] inline-grid size-4 shrink-0 place-items-center rounded-full text-white', ok ? 'bg-success' : 'bg-danger')}>{ok ? <Check size={11} /> : <Minus size={11} />}</span>
      <div className="min-w-0 flex-1">
        <ReplyText id={m.id} text={text} live={live} />
        {exec?.charged != null && exec.charged > 0 && <span className="mt-0.5 block text-[11px] text-muted-2">{exec.charged} credit{exec.charged === 1 ? '' : 's'} used</span>}
      </div>
    </div>
  )
}

/** While the planning request is in flight: a live thought chip (real elapsed time) and the files being read. */
function PlanningTrace({ attachments }: { attachments: Attachment[] }) {
  const nodes = useMemo(() => buildTrace({ steps: [], attachments, planning: true }), [attachments])
  return <div role="status" aria-label="Geni is working"><ThinkingState nodes={nodes} tools={GENI_TOOL_REGISTRY} working /></div>
}

/** The Geni conversation, rendered as user bubbles and agent turns with an activity rail. */
export function GeniTranscript({ messages }: { messages: GeniMessage[] }) {
  const busy = useGeni((s) => s.busy)
  const executions = useGeni((s) => s.executions)
  const outcomes = useMemo(() => {
    const map = new Map<string, GeniMessage>()
    for (const m of messages) if (m.metadata?.outcome && m.metadata.executionId) map.set(String(m.metadata.executionId), m)
    return map
  }, [messages])
  const planned = useMemo(() => new Set(messages.filter((m) => Array.isArray(m.metadata?.plan) && (m.metadata!.plan as unknown[]).length > 0).map((m) => String(m.metadata!.executionId))), [messages])
  const last = messages[messages.length - 1]
  const planning = busy && last?.role === 'user'
  const anyRunning = Object.values(executions).some((e) => e.steps.some((s) => s.status === 'ready' || s.status === 'running'))

  return (
    <>
      {messages.map((m, i) => {
        if (m.role === 'user') return <UserBubble key={m.id} m={m} />
        if (m.metadata?.outcome) return <OutcomeMessage key={m.id} m={m} compact={planned.has(String(m.metadata.executionId))} />
        return <AssistantTurn key={m.id} m={m} prev={messages[i - 1]} outcome={m.metadata?.executionId ? outcomes.get(String(m.metadata.executionId)) : undefined} />
      })}
      {planning && <PlanningTrace attachments={attachmentsOf(last)} />}
      {busy && !planning && !anyRunning && (
        <div className="flex items-center gap-2 pl-1 text-[12px] text-muted" role="status"><span className="geni-dots" aria-hidden><span /><span /><span /></span>Geni is working…</div>
      )}
    </>
  )
}

export function GeniErrorLine({ text }: { text: string }) {
  return <div role="alert" className="flex items-start gap-2 rounded-lg border border-line bg-app px-3 py-2 text-[13px]"><CircleAlert size={15} className="mt-0.5 shrink-0 text-danger" />{text}</div>
}
