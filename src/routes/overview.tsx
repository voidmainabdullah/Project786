import { createFileRoute } from '@tanstack/react-router'
import { OverviewPage } from '#/pages/OverviewPage'

export const Route = createFileRoute('/overview')({
  head: () => ({ meta: [{ title: 'Dashboard · GeniCRM' }] }),
  component: OverviewPage,
})
