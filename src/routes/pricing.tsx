import { createFileRoute } from '@tanstack/react-router'
import { PricingPage } from '#/pages/PricingPage'

export const Route = createFileRoute('/pricing')({
  head: () => ({ meta: [{ title: 'Pricing · GeniCRM' }, { name: 'description', content: 'Plans and pricing for GeniCRM.' }] }),
  component: PricingPage,
})
