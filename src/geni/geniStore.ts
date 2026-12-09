import { create } from 'zustand'
import { api, ApiFailure } from '#/lib/api'
import { useAccountStore } from '#/stores/accountStore'
import { useStudioLayout } from '#/stores/studioLayoutStore'
import { readyOf, toPayload, useAttachments } from '#/files/attachStore'
import { runClientTool, workspaceContext } from './clientTools'
import type { GeniStep } from './tools'

export interface GeniMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  metadata?: Record<string, any>
}
export interface GeniConversation { id: string; title: string; updated_at: string }
export type GeniBlock = { kind: 'ai_not_configured' | 'feature_unavailable' | 'insufficient_credits' | 'setup_required' | 'unauthorized'; message: string; missing?: string[] }

interface TaskResponse {
  conversationId?: string
  executionId: string
  status: string
  steps: GeniStep[]
  messages?: GeniMessage[]
  pending?: boolean
  charged?: number
}

interface State {
  open: boolean
  /** a request is in flight (planning, running steps or settling) */
  busy: boolean
  conversationId?: string
  messages: GeniMessage[]
  /** live step state per execution, so cards update while a task runs */
  executions: Record<string, { steps: GeniStep[]; status: string; charged?: number }>
  /** measured wall time of each planning request sent from this browser, by execution id */
  planMs: Record<string, number>
  /** assistant messages that arrived during this session (they stream in once; loaded history renders at once) */
  live: Record<string, true>
  block?: GeniBlock
  error?: string
  history: GeniConversation[]
  historyOpen: boolean
  setOpen: (v: boolean) => void
  send: (text: string) => Promise<void>
  confirm: (executionId: string, stepIds: string[]) => Promise<void>
  decline: (executionId: string, stepIds: string[]) => Promise<void>
  newChat: () => void
  toggleHistory: () => Promise<void>
  openConversation: (id: string) => Promise<void>
}

const BLOCK_CODES = new Set(['ai_not_configured', 'feature_unavailable', 'insufficient_credits', 'setup_required', 'unauthorized'])

export const useGeni = create<State>((set, get) => {
  /** Applies a server response: new messages, live steps, then runs any client steps the server marked ready and reports the real results. */
  const apply = async (res: TaskResponse): Promise<void> => {
    set((s) => {
      const seen = new Set(s.messages.map((m) => m.id))
      const fresh = (res.messages ?? []).filter((m) => !seen.has(m.id)).map((m) => ({ id: m.id, role: m.role, content: m.content, metadata: (m as any).metadata }))
      const live = { ...s.live }
      for (const m of fresh) if (m.role === 'assistant') live[m.id] = true
      return {
        conversationId: res.conversationId ?? s.conversationId,
        messages: [...s.messages, ...fresh],
        live,
        executions: { ...s.executions, [res.executionId]: { steps: res.steps, status: res.status, charged: res.charged } },
      }
    })
    if (!res.pending) {
      void useAccountStore.getState().refresh()
      return
    }
    const ready = res.steps.filter((x) => x.kind === 'client' && x.status === 'ready')
    if (ready.length === 0) return // waiting for the person to confirm a deletion
    const results = ready.map((step) => {
      const out = runClientTool(step)
      return out.ok ? { stepId: step.id, status: 'succeeded' as const, result: out.result } : { stepId: step.id, status: 'failed' as const, error: out.error }
    })
    const next = await api<TaskResponse>('/api/geni', { body: { action: 'report', executionId: res.executionId, results } })
    await apply(next)
  }

  const guard = async (fn: () => Promise<void>) => {
    set({ busy: true, error: undefined })
    try {
      await fn()
    } catch (e) {
      if (e instanceof ApiFailure && BLOCK_CODES.has(e.code)) set({ block: { kind: e.code as GeniBlock['kind'], message: e.message, missing: e.data.missing } })
      else set({ error: e instanceof Error ? e.message : 'Something went wrong.' })
    } finally {
      set({ busy: false })
    }
  }

  return {
    open: false,
    busy: false,
    messages: [],
    executions: {},
    planMs: {},
    live: {},
    history: [],
    historyOpen: false,
    setOpen: (open) => {
      // Geni and the Studio panel share the same corner: opening one tucks the other away
      if (open && useStudioLayout.getState().launcher === 'open') useStudioLayout.getState().setLauncher('minimized')
      set({ open })
    },
    send: async (text) => {
      const files = useAttachments.getState().items.geni ?? []
      if (files.some((a) => a.status === 'reading')) return
      const ready = readyOf(files)
      const clean = text.trim() || (ready.length ? 'Summarize the attached file.' : '')
      if (!clean || get().busy) return
      const attachments = toPayload(files)
      const meta = ready.length ? { attachments: ready.map((a) => ({ name: a.name, kind: a.kind })) } : undefined
      set((s) => ({ messages: [...s.messages, { id: `local_${Date.now()}`, role: 'user', content: clean, metadata: meta }], historyOpen: false, block: undefined }))
      await guard(async () => {
        const t0 = Date.now()
        const res = await api<TaskResponse>('/api/geni', { body: { action: 'message', conversationId: get().conversationId, message: clean, context: workspaceContext(), ...(attachments.length ? { attachments } : {}) } })
        // replace the optimistic bubble with the stored one
        set((s) => ({ messages: s.messages.filter((m) => !m.id.startsWith('local_')), planMs: res.executionId ? { ...s.planMs, [res.executionId]: Date.now() - t0 } : s.planMs }))
        await apply(res)
      })
      // a failed request leaves the optimistic bubble in place so the person can see what they sent next to the error
    },
    confirm: async (executionId, stepIds) => {
      await guard(async () => {
        const res = await api<TaskResponse>('/api/geni', { body: { action: 'confirm', executionId, stepIds } })
        await apply({ ...res, pending: true })
      })
    },
    decline: async (executionId, stepIds) => {
      await guard(async () => {
        const res = await api<TaskResponse>('/api/geni', { body: { action: 'cancel', executionId, stepIds } })
        await apply(res)
      })
    },
    newChat: () => {
      useAttachments.getState().clear('geni')
      set({ conversationId: undefined, messages: [], executions: {}, error: undefined, block: undefined, historyOpen: false })
    },
    toggleHistory: async () => {
      const next = !get().historyOpen
      set({ historyOpen: next })
      if (!next) return
      try {
        const res = await api<{ conversations: GeniConversation[] }>('/api/geni')
        set({ history: res.conversations })
      } catch (e) {
        set({ error: e instanceof Error ? e.message : 'Could not load your history.' })
      }
    },
    openConversation: async (id) => {
      await guard(async () => {
        const res = await api<{ messages: GeniMessage[] }>(`/api/geni?conversationId=${encodeURIComponent(id)}`)
        set({ conversationId: id, messages: res.messages, executions: {}, historyOpen: false })
      })
    },
  }
})

// the other direction of the shared corner: opening the Studio panel closes Geni
useStudioLayout.subscribe((s, prev) => {
  if (s.launcher === 'open' && prev.launcher !== 'open' && useGeni.getState().open) useGeni.setState({ open: false })
})
