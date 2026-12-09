import { createFileRoute } from '@tanstack/react-router'
import { activeProvider, getAdapter } from '#/server/billing'
import { processBillingEvent } from '#/server/billing/process'
import { adminClient } from '#/server/context'
import { primeRuntimeConfig, readConfig, readServerEnv } from '#/server/env'
import { ApiError, json, respond, setupRequired } from '#/server/http'

/**
 * Generic, signature-verified billing webhook. The ONLY thing that can activate a subscription or grant plan credits is a
 * verified event arriving here. The provider is chosen by BILLING_PROVIDER (default whop); verification, parsing and the
 * provider's event vocabulary live in the adapter, everything after that is provider-agnostic.
 */
export const Route = createFileRoute('/api/billing/webhook')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          await primeRuntimeConfig()
          const env = readServerEnv()
          const config = readConfig(env)
          const adapter = getAdapter(activeProvider(env))
          if (!adapter) throw new ApiError(503, 'billing_not_configured', 'Billing not configured: unknown BILLING_PROVIDER.')
          const missing = adapter.missing(config)
          if (missing.length) throw setupRequired(missing)

          const raw = await request.text()
          const verdict = await adapter.verifyWebhook(config, request.headers, raw)
          if (!verdict.ok) throw new ApiError(401, 'invalid_signature', 'The webhook signature could not be verified.')

          const event = adapter.parseEvent(raw)
          if (!event) return json({ ok: true, status: 'ignored', detail: 'unsupported event type' })

          let payload: unknown = {}
          try {
            payload = JSON.parse(raw)
          } catch {
            /* parseEvent already succeeded, so this cannot happen; keep the guard */
          }
          // a thrown error returns 500 on purpose: the provider retries, and every step is idempotent
          const result = await processBillingEvent(adminClient(config), event, payload)
          return json({ ok: result.status !== 'failed', ...result }, result.status === 'failed' ? 202 : 200)
        }),
    },
  },
})
