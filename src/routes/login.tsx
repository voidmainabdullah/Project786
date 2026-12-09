import { createFileRoute } from '@tanstack/react-router'
import { AuthPage } from '#/pages/AuthPage'

export const Route = createFileRoute('/login')({
  head: () => ({ meta: [{ title: 'Sign in · GeniCRM' }] }),
  component: () => <AuthPage mode="login" />,
})
