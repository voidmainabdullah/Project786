import { useEffect, useState } from 'react'
import { CATEGORY_LABELS, CATEGORY_ORDER, type ConnectorState } from '#/lib/integrations/types'
import type { IntegrationEvent } from '#/lib/integrations/types'
import { errorMessage } from '#/lib/api'
import { Loadable } from '#/lib/useApiData'
import { integrationsApi } from '#/services/integrations/client'
import { usePerms } from '#/hooks/useData'
import { confirmDialog, toast } from '#/utils/toast'
import { Button } from '#/components/ui/Button'
import { Drawer } from '#/components/ui/Modal'
import { Badge, Card, Notice, Spinner } from '#/components/ui/misc'
import { Field, Input, Select, Switch } from '#/components/ui/controls'
import { Icon } from '#/components/ui/Icon'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { AppLink } from '#/components/layout/AppLink'
import { WhatsAppConnectButton } from './WhatsAppConnectButton'
import { isLive, STATUS_COLOR, STATUS_LABEL, useConnectors, type ConnectorView } from './useConnectors'

const fmt = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '')

function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <Field label={label}>
      <div className="flex gap-1.5">
        <Input readOnly value={value} onFocus={(e) => e.currentTarget.select()} className="font-mono text-[12px]" />
        <Button size="sm" icon="Copy" onClick={() => void navigator.clipboard?.writeText(value).then(() => toast.success('Copied'))}>Copy</Button>
      </div>
    </Field>
  )
}

function ConnectAction({ v, onChange, compact }: { v: ConnectorView; onChange: () => void; compact?: boolean }) {
  const { def, state } = v
  const [busy, setBusy] = useState(false)
  if (!state || state.status === 'setup_required') return null
  const reconnect = state.status === 'error' || state.status === 'connected'
  if (def.auth === 'embedded_signup') {
    const pc = state.publicConfig ?? {}
    return <WhatsAppConnectButton appId={pc.appId ?? ''} configId={pc.configId ?? ''} graphVersion={pc.graphVersion ?? 'v24.0'} reconnect={reconnect} onConnected={onChange} />
  }
  // credentials are typed into the details drawer
  if (def.auth === 'credentials') return null
  const go = async () => {
    setBusy(true)
    try {
      const r = await integrationsApi.connect(def.id)
      if (r.url) {
        window.location.href = r.url
        return
      }
      toast.success(`${def.name} connected`)
      onChange()
    } catch (e) {
      toast.error(`${def.name} could not be connected`, errorMessage(e))
      onChange()
    } finally {
      setBusy(false)
    }
  }
  const label = def.auth === 'env' ? (reconnect ? 'Re-check' : 'Enable') : reconnect ? 'Reconnect' : 'Connect'
  return <Button size={compact ? 'xs' : 'sm'} variant={reconnect ? 'secondary' : 'primary'} icon={def.auth === 'oauth' ? 'ExternalLink' : 'Plug'} disabled={busy} onClick={() => void go()}>{busy ? 'Working…' : label}</Button>
}

function CredentialsForm({ v, onChange }: { v: ConnectorView; onChange: () => void }) {
  const { def, state } = v
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries((def.configFields ?? []).map((f) => [f.id, f.secret ? '' : String(state?.config[f.id] ?? '')])))
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await integrationsApi.connect(def.id, vals)
      toast.success(`${def.name} connected`)
      onChange()
    } catch (e) {
      toast.error(`${def.name} could not be connected`, errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-3">
      {(def.configFields ?? []).map((f) => (
        <Field key={f.id} label={f.label} hint={f.secret && state?.config[f.id] === true ? 'Saved (encrypted). Leave empty to keep it.' : f.hint} required={f.required && !(f.secret && state?.config[f.id] === true)}>
          {f.type === 'select' ? (
            <Select value={vals[f.id] ?? ''} onChange={(e) => setVals({ ...vals, [f.id]: e.target.value })} items={(f.options ?? []).map((o) => ({ value: o.value, label: o.label }))} />
          ) : (
            <Input type={f.type === 'password' ? 'password' : f.type === 'email' ? 'email' : 'text'} autoComplete="off" placeholder={f.placeholder} value={vals[f.id] ?? ''} onChange={(e) => setVals({ ...vals, [f.id]: e.target.value })} />
          )}
        </Field>
      ))}
      <p className="text-xs text-muted">Credentials are checked with {def.name}, then stored encrypted on the server. They are never shown again or sent to this browser.</p>
      <Button variant="primary" icon="Plug" disabled={busy} onClick={() => void save()}>{busy ? 'Checking…' : isLive(state) ? 'Save and reconnect' : 'Connect'}</Button>
    </div>
  )
}

function SyncPrefs({ v, onChange }: { v: ConnectorView; onChange: () => void }) {
  const { def, state } = v
  const [prefs, setPrefs] = useState(state?.syncPrefs ?? {})
  useEffect(() => setPrefs(state?.syncPrefs ?? {}), [state?.syncPrefs])
  if (!def.syncOptions?.length) return null
  const save = async (next: Record<string, boolean | string>) => {
    setPrefs(next)
    try {
      await integrationsApi.savePrefs(def.id, next)
      onChange()
    } catch (e) {
      toast.error('Preferences were not saved', errorMessage(e))
    }
  }
  return (
    <section className="space-y-3">
      <h3 className="section-label">Sync preferences</h3>
      {def.syncOptions.map((o) =>
        o.type === 'boolean' ? (
          <div key={o.id}>
            <Switch checked={!!prefs[o.id]} onChange={(val) => void save({ ...prefs, [o.id]: val })} label={o.label} />
            {o.description && <p className="ml-11 text-xs text-muted">{o.description}</p>}
          </div>
        ) : (
          <Field key={o.id} label={o.label} hint={o.description}>
            <Select value={String(prefs[o.id] ?? o.default)} onChange={(e) => void save({ ...prefs, [o.id]: e.target.value })} items={(o.options ?? []).map((x) => ({ value: x.value, label: x.label }))} />
          </Field>
        ),
      )}
    </section>
  )
}

function EventLog({ id, nonce }: { id: string; nonce: number }) {
  const [events, setEvents] = useState<IntegrationEvent[] | null>(null)
  useEffect(() => {
    let live = true
    integrationsApi.events(id).then((r) => live && setEvents(r.events), () => live && setEvents([]))
    return () => { live = false }
  }, [id, nonce])
  return (
    <section>
      <h3 className="section-label mb-2">Activity and errors</h3>
      {events === null ? <Spinner size={14} /> : events.length === 0 ? <p className="text-[13px] text-muted">Nothing yet.</p> : (
        <ul className="space-y-1.5">
          {events.map((e) => (
            <li key={e.id} className="flex items-start gap-2 text-[13px]">
              <Icon name={e.level === 'error' ? 'AlertTriangle' : e.level === 'warning' ? 'Info' : 'CircleCheck'} size={14} className={e.level === 'error' ? 'mt-0.5 shrink-0 text-danger' : 'mt-0.5 shrink-0 text-muted'} />
              <div className="min-w-0"><div>{e.message}</div><div className="text-xs text-muted-2">{fmt(e.created_at)}</div></div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function ConnectorDrawer({ v, onClose, onChange }: { v: ConnectorView; onClose: () => void; onChange: () => void }) {
  const { def, state } = v
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState<'test' | 'disconnect' | null>(null)
  const can = usePerms().can('accessSettings')
  const refresh = () => {
    setNonce((n) => n + 1)
    onChange()
  }
  const test = async () => {
    setBusy('test')
    try {
      const r = await integrationsApi.test(def.id)
      toast.success(`${def.name} works`, r.detail)
    } catch (e) {
      toast.error(`${def.name} test failed`, errorMessage(e))
    } finally {
      setBusy(null)
      refresh()
    }
  }
  const disconnect = async () => {
    const ok = await confirmDialog({ title: `Disconnect ${def.name}?`, message: `${def.disconnectNote ?? 'Existing CRM data is kept.'} You can reconnect at any time.`, confirmLabel: 'Disconnect', danger: true })
    if (!ok) return
    setBusy('disconnect')
    try {
      await integrationsApi.disconnect(def.id)
      toast.success(`${def.name} disconnected`, 'Your CRM data was kept.')
    } catch (e) {
      toast.error('Could not disconnect', errorMessage(e))
    } finally {
      setBusy(null)
      refresh()
    }
  }
  const pc = state?.publicConfig ?? {}
  return (
    <Drawer open onClose={onClose} title={def.name} subtitle={CATEGORY_LABELS[def.category]} width="max-w-xl">
      <div className="space-y-6 p-5">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-subtle text-link"><Icon name={def.icon} size={18} /></span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2"><Badge color={state ? STATUS_COLOR[state.status] : undefined}>{state ? STATUS_LABEL[state.status] : 'Loading…'}</Badge>{state?.accountLabel && <span className="truncate text-[13px] text-muted">{state.accountLabel}</span>}</div>
            <p className="mt-1 text-[13px] text-muted">{def.description}</p>
            {state?.connectedAt && isLive(state) && <p className="mt-1 text-xs text-muted-2">Connected {fmt(state.connectedAt)}{state.lastSyncAt ? ` · last sync ${fmt(state.lastSyncAt)}` : ''}</p>}
          </div>
        </div>

        {state?.status === 'setup_required' && <SetupRequired missing={state.missing}>{def.name} needs server configuration before anyone can connect it.</SetupRequired>}
        {state?.status === 'error' && <Notice tone="danger"><strong>{def.name} needs attention.</strong> {state.lastError} {state.lastErrorAt && <span className="text-muted">({fmt(state.lastErrorAt)})</span>}</Notice>}

        {can && state && state.status !== 'setup_required' && (
          <section className="space-y-3">
            <h3 className="section-label">Connection</h3>
            {def.auth === 'credentials' ? <CredentialsForm v={v} onChange={refresh} /> : <div className="flex flex-wrap gap-2"><ConnectAction v={v} onChange={refresh} /></div>}
            {def.auth === 'env' && <p className="text-xs text-muted">This provider uses the account configured on the server ({def.requiredEnv.join(', ')}). Enabling checks the key with {def.name}.</p>}
            {isLive(state) && (
              <div className="flex flex-wrap gap-2">
                <Button icon="RefreshCw" disabled={!!busy} onClick={() => void test()}>{busy === 'test' ? 'Testing…' : 'Test connection'}</Button>
                <Button variant="ghost" icon="Unlink" disabled={!!busy} onClick={() => void disconnect()}>Disconnect</Button>
              </div>
            )}
          </section>
        )}

        {(pc.redirectUri || pc.inboundUrl || pc.webhookUrl) && (
          <section className="space-y-3">
            <h3 className="section-label">Addresses for {def.name}</h3>
            {pc.redirectUri && <CopyRow label="OAuth redirect URL (add it to the OAuth app)" value={pc.redirectUri} />}
            {pc.inboundUrl && <CopyRow label="Inbound email webhook URL (private)" value={pc.inboundUrl} />}
            {pc.webhookUrl && <CopyRow label={def.id === 'whatsapp' ? 'Webhook callback URL (Meta app > WhatsApp > Configuration)' : 'Webhook URL (private)'} value={pc.webhookUrl} />}
          </section>
        )}

        <section>
          <h3 className="section-label mb-2">Permissions</h3>
          <ul className="space-y-1 text-[13px]">{def.permissions.map((p) => <li key={p} className="flex gap-2"><Icon name="ShieldCheck" size={14} className="mt-0.5 shrink-0 text-muted" />{p}</li>)}</ul>
          {def.id === 'whatsapp' && <p className="mt-2 text-xs text-muted">Conversation charges are billed by Meta to your own WhatsApp Business account. GeniCRM never handles that billing.</p>}
        </section>

        {state && state.status !== 'setup_required' && <SyncPrefs v={v} onChange={refresh} />}
        {state && state.status !== 'setup_required' && <EventLog id={def.id} nonce={nonce} />}

        <div className="flex flex-wrap gap-3 text-[13px]">
          {def.appPath && isLive(state) && <AppLink to={def.appPath} className="font-medium text-link hover:underline">Open in GeniCRM</AppLink>}
          {def.docsUrl && <a href={def.docsUrl} target="_blank" rel="noreferrer" className="font-medium text-link hover:underline">{def.name} documentation</a>}
        </div>
      </div>
    </Drawer>
  )
}

function ConnectorCard({ v, onOpen, onChange }: { v: ConnectorView; onOpen: () => void; onChange: () => void }) {
  const { def, state } = v
  return (
    <Card className="flex flex-col p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-subtle text-link"><Icon name={def.icon} size={17} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-[14px] font-semibold">{def.name}</h3><Badge color={state ? STATUS_COLOR[state.status] : undefined}>{state ? STATUS_LABEL[state.status] : '…'}</Badge></div>
          <p className="mt-0.5 line-clamp-2 text-xs text-muted">{state?.accountLabel && isLive(state) ? state.accountLabel : def.description}</p>
        </div>
      </div>
      {state?.status === 'setup_required' && <p className="mt-2 text-xs text-muted">Missing: {state.missing.map((m, i) => <span key={m}>{i > 0 && ', '}<code className="rounded bg-subtle px-1 font-mono text-[11px] text-fg">{m}</code></span>)}</p>}
      {state?.status === 'error' && <p className="mt-2 line-clamp-2 text-xs text-danger">{state.lastError}</p>}
      <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-3">
        <Button size="xs" icon="Settings2" onClick={onOpen}>{isLive(state) ? 'Manage' : 'Details'}</Button>
        {!isLive(state) && <ConnectAction v={v} onChange={onChange} compact />}
        {state?.status === 'error' && def.auth !== 'credentials' && <ConnectAction v={v} onChange={onChange} compact />}
      </div>
    </Card>
  )
}

export function ConnectorsPanel({ categories }: { categories?: string[] }) {
  const q = useConnectors()
  const [open, setOpen] = useState<string | null>(null)
  const views = q.views.filter((v) => !categories || categories.includes(v.def.category))
  const current = open ? q.byId(open) : undefined
  const cats = CATEGORY_ORDER.filter((c) => views.some((v) => v.def.category === c))
  return (
    <Loadable q={q} label="Integrations need sign-in, which is not connected yet.">
      {() => (
    <div className="space-y-7">
      {cats.map((c) => (
        <section key={c}>
          <h2 className="section-label mb-2.5">{CATEGORY_LABELS[c]}</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {views.filter((v) => v.def.category === c).map((v) => <ConnectorCard key={v.def.id} v={v} onOpen={() => setOpen(v.def.id)} onChange={q.reload} />)}
          </div>
        </section>
      ))}
      {current && <ConnectorDrawer v={current} onClose={() => setOpen(null)} onChange={q.reload} />}
    </div>
      )}
    </Loadable>
  )
}

export type { ConnectorState }
