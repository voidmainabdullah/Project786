import { createFileRoute } from '@tanstack/react-router'
import { requireUser } from '#/server/context'
import { GeniBody, handleGeni, listConversations, loadConversation } from '#/server/geni'
import { ApiError, keepAliveJson, readJson, respond } from '#/server/http'

/** Geni: POST runs a task step (message / confirm / report / cancel); GET lists conversations or loads one (?conversationId=). */
export const Route = createFileRoute('/api/geni')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          // a message can carry PDFs / images (base64) and extracted file text: refuse an oversized body before parsing it
          if (Number(request.headers.get('content-length')) > 24 * 1024 * 1024) throw new ApiError(413, 'payload_too_large', 'That message with its attachments is too large. Attach fewer or smaller files.')
          const body = await readJson(request, (v) => GeniBody.parse(v))
          // the model step can run for a minute or more: keep the connection busy so it is never dropped as idle
          return keepAliveJson(() => handleGeni(ctx, body))
        }),
      GET: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const id = new URL(request.url).searchParams.get('conversationId')
          if (id) return { ok: true, messages: await loadConversation(ctx, id) }
          return { ok: true, conversations: await listConversations(ctx) }
        }),
    },
  },
})
