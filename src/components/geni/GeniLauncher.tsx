import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { History, Plus, SendHorizontal, X } from 'lucide-react'
import { useGeni } from '#/geni/geniStore'
import { useAuthStore } from '#/genius/auth/authStore'
import { useAccountStore } from '#/stores/accountStore'
import { Spinner } from '#/components/ui/misc'
import { AttachButton, AttachmentChips, DropOverlay, EMPTY, useFileDrop } from '#/components/files/Attachments'
import { ImportAssistant } from '#/components/files/ImportAssistant'
import { useAttachments } from '#/files/attachStore'
import { useAiPrefetch } from '#/hooks/useAiPrefetch'
import { cn } from '#/utils/id'
import { GeniIcon } from './GeniIcon'
import { GeniErrorLine, GeniTranscript } from './GeniTranscript'

const FILE_STARTERS = ['Summarize this file', 'What CRM fields fit this data?', 'Extract the records from it']
const STARTERS = ['How many credits do I have left?', 'List the modules in my workspace', 'How much storage am I using?']

/** Floating bottom-right AI tasker. Separate from Genius Studio: its own conversations, credits per task and tools. */
export function GeniLauncher() {
  const open = useGeni((s) => s.open)
  const setOpen = useGeni((s) => s.setOpen)
  const busy = useGeni((s) => s.busy)
  const status = useAuthStore((s) => s.status)
  if (status !== 'signedIn' && status !== 'unconfigured') return null
  return (
    <div className="no-print">
      {open && <GeniPanel />}
      <ImportAssistant />
      <button
        type="button"
        aria-label={open ? 'Close Geni' : 'Open Geni, your task assistant'}
        aria-expanded={open}
        title="Geni"
        onClick={() => setOpen(!open)}
        className="fixed right-4 bottom-4 z-40 grid size-12 place-items-center rounded-full border border-line bg-surface shadow-[0_8px_24px_-8px_var(--shadow-c)] transition hover:-translate-y-0.5 hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]"
        data-testid="geni-button"
      >
        <GeniIcon size={34} active={busy} />
      </button>
    </div>
  )
}

function GeniPanel() {
  const { messages, executions, busy, error, block, history, historyOpen, conversationId } = useGeni()
  const { setOpen, send, newChat, toggleHistory, openConversation } = useGeni.getState()
  const authStatus = useAuthStore((s) => s.status)
  const cost = useAccountStore((s) => s.costOf('geni_task'))
  const [text, setText] = useState('')
  const files = useAttachments((s) => s.items.geni) ?? EMPTY
  const reading = files.some((a) => a.status === 'reading')
  const readyCount = files.filter((a) => a.status === 'ready').length
  const drop = useFileDrop('geni', busy || authStatus === 'unconfigured')
  const endRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  useAiPrefetch('geni', true, text)

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }) }, [messages, executions, busy, error, block])
  // a streaming reply or an expanding trace grows the list: keep following it while the reader is at the bottom
  useEffect(() => {
    const el = listRef.current
    const scroller = el?.parentElement
    if (!el || !scroller || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 140) endRef.current?.scrollIntoView({ block: 'end' })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [historyOpen, authStatus])

  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    if ((!text.trim() && !readyCount) || busy || reading) return
    const t = text
    setText('')
    void send(t)
  }

  return (
    <section aria-label="Geni" {...drop.handlers} className="launcher-in fixed right-4 bottom-20 z-40 flex h-[min(660px,calc(100vh-7rem))] w-[420px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_24px_60px_-16px_var(--shadow-c)]" data-testid="geni-panel">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3.5">
        <GeniIcon size={26} active={busy} />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="text-[13.5px] font-semibold">Geni</div>
          <div className="truncate text-[11px] text-muted">{busy ? 'Working on it…' : 'Your task assistant'}</div>
        </div>
        <HeadBtn label="Past conversations" onClick={() => void toggleHistory()} active={historyOpen}><History size={15} /></HeadBtn>
        <HeadBtn label="New conversation" onClick={newChat} disabled={busy || messages.length === 0}><Plus size={16} /></HeadBtn>
        <HeadBtn label="Close" onClick={() => setOpen(false)}><X size={15} /></HeadBtn>
      </header>

      {historyOpen ? (
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-2">
          <div className="section-label px-2 py-1.5">Past conversations</div>
          {history.length === 0 && <p className="px-2 py-3 text-[13px] text-muted">No conversations yet.</p>}
          {history.map((h) => (
            <button key={h.id} type="button" onClick={() => void openConversation(h.id)} className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-subtle', h.id === conversationId && 'bg-subtle')}>
              <span className="min-w-0 flex-1 truncate">{h.title || 'Conversation'}</span>
              <span className="shrink-0 text-[11px] text-muted-2">{new Date(h.updated_at).toLocaleDateString()}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="scroll-thin min-h-0 flex-1 space-y-3 overflow-y-auto px-3.5 py-3" aria-live="polite">
          {authStatus === 'unconfigured' ? (
            <Blocked title="Setup required" message="Geni needs sign-in to be connected first. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY." />
          ) : (
            <>
              {messages.length === 0 && <Intro onPick={(t) => void send(t)} disabled={busy} />}
              <div ref={listRef} className="space-y-3">
                <GeniTranscript messages={messages} />
              </div>
              {block && <BlockCard kind={block.kind} message={block.message} missing={block.missing} />}
              {error && <GeniErrorLine text={error} />}
            </>
          )}
          <div ref={endRef} />
        </div>
      )}

      <DropOverlay show={drop.over} />
      <form onSubmit={submit} className="shrink-0 border-t border-line p-2.5">
        <div className="scroll-thin max-h-40 overflow-y-auto"><AttachmentChips scope="geni" items={files} /></div>
        {readyCount > 0 && messages.length === 0 && !busy && (
          <ul className="mb-2 flex flex-wrap gap-1.5" aria-label="Things to ask about the file">
            {FILE_STARTERS.map((q) => <li key={q}><button type="button" onClick={() => void send(q)} className="rounded-full border border-line bg-app px-2.5 py-1 text-[11.5px] text-muted transition hover:bg-subtle hover:text-fg">{q}</button></li>)}
          </ul>
        )}
        <div className="flex items-end gap-2 rounded-xl border border-line bg-app px-3 py-2 focus-within:border-primary">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) submit(e) }}
            rows={1}
            maxLength={4000}
            aria-label="Message Geni"
            placeholder={readyCount ? 'Ask about the attached file…' : 'Ask Geni to do something…'}
            disabled={busy || authStatus === 'unconfigured'}
            className="max-h-28 min-h-6 flex-1 resize-none bg-transparent text-[13.5px] outline-none placeholder:text-muted-2 disabled:opacity-60"
          />
          <AttachButton scope="geni" disabled={busy || authStatus === 'unconfigured'} />
          <button type="submit" aria-label="Send" disabled={(!text.trim() && !readyCount) || reading || busy || authStatus === 'unconfigured'} className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary text-white transition hover:bg-primary-strong disabled:cursor-not-allowed disabled:opacity-40">
            {busy ? <Spinner size={13} /> : <SendHorizontal size={14} />}
          </button>
        </div>
        <p className="mt-1.5 px-1 text-[11px] text-muted-2">{cost != null ? `Each task uses ${cost} credit${cost === 1 ? '' : 's'}; nothing is charged if it fails.` : 'Geni only does what it can really do, and asks before deleting.'}</p>
      </form>
    </section>
  )
}

function HeadBtn({ label, onClick, children, disabled, active }: { label: string; onClick: () => void; children: React.ReactNode; disabled?: boolean; active?: boolean }) {
  return <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className={cn('grid size-8 place-items-center rounded-lg text-muted transition hover:bg-subtle hover:text-fg disabled:opacity-40', active && 'bg-subtle text-fg')}>{children}</button>
}

function Intro({ onPick, disabled }: { onPick: (t: string) => void; disabled: boolean }) {
  return (
    <div className="pt-4 text-center">
      <div className="mx-auto grid w-fit place-items-center"><GeniIcon size={52} /></div>
      <p className="mt-3 text-sm font-medium">Hi, I’m Geni.</p>
      <p className="mx-auto mt-1 max-w-[16rem] text-[13px] text-muted">Tell me a task and I’ll do it with your real data: add or change records, check credits and storage. I’ll ask before deleting anything.</p>
      <ul className="mt-4 flex flex-wrap justify-center gap-1.5">
        {STARTERS.map((s) => <li key={s}><button type="button" disabled={disabled} onClick={() => onPick(s)} className="rounded-full border border-line bg-app px-3 py-1.5 text-xs text-muted transition hover:bg-subtle hover:text-fg disabled:opacity-50">{s}</button></li>)}
      </ul>
    </div>
  )
}

function Blocked({ title, message }: { title: string; message: string }) {
  return (
    <div role="status" className="rounded-xl border border-line bg-app p-3.5 text-[13px]">
      <p className="font-medium">{title}</p>
      <p className="mt-1 text-muted">{message}</p>
    </div>
  )
}

function BlockCard({ kind, message, missing }: { kind: string; message: string; missing?: string[] }) {
  if (kind === 'ai_not_configured') return <Blocked title="AI not configured" message={`${message}`} />
  if (kind === 'setup_required') return <Blocked title="Setup required" message={`${message}${missing?.length ? '' : ''}`} />
  return (
    <div role="alert" className="rounded-xl border border-line bg-app p-3.5 text-[13px]">
      <p className="font-medium">{kind === 'feature_unavailable' ? 'Not in your plan' : kind === 'insufficient_credits' ? 'Out of credits' : 'Please sign in again'}</p>
      <p className="mt-1 text-muted">{message}</p>
      {kind === 'feature_unavailable' && <Link to="/billing" className="mt-2 inline-block font-medium text-link hover:underline">See plans</Link>}
      {kind === 'insufficient_credits' && <Link to="/usage" className="mt-2 inline-block font-medium text-link hover:underline">View credits</Link>}
    </div>
  )
}
