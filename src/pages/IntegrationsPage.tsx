import { useEffect, useState } from 'react'
import { getConnector } from '#/lib/integrations'
import { toast } from '#/utils/toast'
import { Page } from '#/components/layout/Page'
import { PageHeader, Tabs } from '#/components/ui/misc'
import { ConnectorsPanel } from '#/components/integrations/ConnectorsPanel'
import { EmailPanel, WhatsAppPanel } from '#/components/integrations/ChannelPanels'
import { FormAutomationPanel } from '#/components/integrations/FormAutomationPanel'
import { WebhooksPanel } from '#/components/integrations/WebhooksPanel'
import { ModuleAutoReplyPanel } from '#/components/integrations/ModuleAutoReplyPanel'

type Tab = 'connectors' | 'email' | 'whatsapp' | 'auto-replies' | 'forms' | 'webhooks'
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'connectors', label: 'Connectors', icon: 'Plug' },
  { id: 'email', label: 'Email', icon: 'Mail' },
  { id: 'whatsapp', label: 'WhatsApp', icon: 'MessageSquare' },
  { id: 'auto-replies', label: 'Module auto-replies', icon: 'Reply' },
  { id: 'forms', label: 'Form automation', icon: 'FormInput' },
  { id: 'webhooks', label: 'Webhooks', icon: 'Webhook' },
]
const OAUTH_ERRORS: Record<string, string> = {
  denied: 'The authorization was cancelled.',
  expired: 'The connection attempt expired. Start it again.',
  exchange_failed: 'The provider did not accept the authorization. See the connector’s activity for details.',
  setup_required: 'The server is not configured for this integration yet.',
  unknown_provider: 'Unknown integration.',
}

export function IntegrationsPage() {
  const [tab, setTab] = useState<Tab>('connectors')

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    const t = sp.get('tab') as Tab | null
    if (t && TABS.some((x) => x.id === t)) setTab(t)
    const connected = sp.get('connected')
    const err = sp.get('oauth_error')
    if (connected) toast.success(`${getConnector(connected)?.name ?? 'Integration'} connected`)
    if (err) toast.error(`${getConnector(sp.get('provider') ?? '')?.name ?? 'The integration'} was not connected`, OAUTH_ERRORS[err] ?? err)
    if (connected || err) window.history.replaceState(null, '', window.location.pathname + (t ? `?tab=${t}` : ''))
  }, [])

  const select = (t: Tab) => {
    setTab(t)
    window.history.replaceState(null, '', `${window.location.pathname}?tab=${t}`)
  }

  return (
    <Page title="Integrations">
      <PageHeader title="Integrations" icon="Plug" description="Connect email, WhatsApp, calendars, meetings, Zendesk and payment providers. Disconnecting an integration never deletes your CRM data." />
      <Tabs tabs={TABS} value={tab} onChange={select} className="mb-5" />
      {tab === 'connectors' && <ConnectorsPanel />}
      {tab === 'email' && <EmailPanel />}
      {tab === 'whatsapp' && <WhatsAppPanel />}
      {tab === 'auto-replies' && <ModuleAutoReplyPanel />}
      {tab === 'forms' && <FormAutomationPanel />}
      {tab === 'webhooks' && <WebhooksPanel />}
    </Page>
  )
}
