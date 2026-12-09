import { createFileRoute, redirect } from '@tanstack/react-router'

// GeniCRM always opens in Genius AI.
export const Route = createFileRoute('/')({
  beforeLoad: () => {
    throw redirect({ to: '/genius', replace: true })
  },
})
