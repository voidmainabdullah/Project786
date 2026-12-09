import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleGeni, READ_TOOL_NAMES } from '#/server/geni'
import { ctxFor, type FakeDb, PLUS_ID, seedDb, USER_ID } from './fakeSupabase'

/**
 * Geni server path with the turn gate and write authority (regressions B, D and invariants I1, I5, I8, I9, I11):
 * confirmations bind to the one waiting task with no model call; questions and discuss-only turns are offered read tools only
 * and any write the model returns anyway is dropped.
 */
const gem = (text: string, calls: { name: string; args: Record<string, unknown> }[] = []) =>
  new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }, ...calls.map((c) => ({ functionCall: c }))] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }), { status: 200 })

const makeDb = () => {
  const db = seedDb()
  db.tables.feature_registry.push({ key: 'geni', label: 'Geni', description: '', category: 'ai', supports_limit: false, sort_order: 20 })
  db.tables.plan_features.push({ plan_id: PLUS_ID, feature_key: 'geni', mode: 'free', limit_value: null })
  db.rpcHandlers.claim_free_credits = () => ({})
  db.rpcHandlers.reserve_credits = () => ({ ok: true, reservation_id: 'res_1', amount: 1 })
  db.rpcHandlers.release_credits = () => ({})
  db.rpcHandlers.commit_credits = () => ({ charged: 1 })
  return db
}
const ctxWith = (db: FakeDb) => ({ ...ctxFor(db, USER_ID), config: { ownerEmails: [], ai: { apiKey: 'k', model: 'm' } } as never })
const offered = (f: ReturnType<typeof vi.fn>, call = 0): string[] => {
  const body = JSON.parse(String((f.mock.calls[call] as unknown as [string, RequestInit])[1].body))
  return (body.tools?.[0]?.functionDeclarations ?? []).map((d: { name: string }) => d.name)
}
type Res = { conversationId: string; executionId: string; status: string; pending: boolean; gate?: string; steps: { id: string; tool: string; status: string }[]; events?: { type: string }[] }

async function proposeDelete(db: FakeDb) {
  const f = vi.fn(async () => gem('I will delete Bilal.', [{ name: 'delete_record', args: { module: 'Leads', recordId: 'rec_bilal' } }]))
  vi.stubGlobal('fetch', f)
  const res = (await handleGeni(ctxWith(db), { action: 'message', message: 'delete the lead Bilal' })) as unknown as Res
  expect(res.status).toBe('awaiting_confirmation')
  expect(offered(f)).toContain('delete_record')
  // the fake stamps geni_* rows on a fixed 2026-01-01 clock; this proposal was just made
  db.tables.geni_task_executions.find((e) => e.id === res.executionId)!.created_at = new Date().toISOString()
  return res
}

describe('Geni turn gate (no model call for yes / no)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('D: "haan" confirms exactly the waiting delete, with no model call and no new credits', async () => {
    const db = makeDb()
    const first = await proposeDelete(db)
    expect(first.events?.map((e) => e.type)).toEqual(['proposal.created', 'approval.required', 'message.completed'])
    const reserves = db.rpcCalls.filter((c) => c.fn === 'reserve_credits').length
    const f = vi.fn(async () => gem('should not be called'))
    vi.stubGlobal('fetch', f)
    const res = (await handleGeni(ctxWith(db), { action: 'message', conversationId: first.conversationId, message: 'haan' })) as unknown as Res
    expect(f).not.toHaveBeenCalled()
    expect(res.gate).toBe('confirm')
    expect(res.executionId).toBe(first.executionId)
    expect(res.pending).toBe(true)
    expect(res.steps[0].status).toBe('ready')
    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits').length).toBe(reserves)
    expect(db.tables.geni_task_executions.find((e) => e.id === first.executionId)?.status).toBe('running')
  })

  it('a second "yes" does not confirm anything again: it is ordinary chat, offered read tools only', async () => {
    const db = makeDb()
    const first = await proposeDelete(db)
    vi.stubGlobal('fetch', vi.fn(async () => gem('x')))
    await handleGeni(ctxWith(db), { action: 'message', conversationId: first.conversationId, message: 'yes' })
    const f = vi.fn(async () => gem('Nothing is waiting.', [{ name: 'delete_record', args: { module: 'Leads', recordId: 'rec_bilal' } }]))
    vi.stubGlobal('fetch', f)
    const again = (await handleGeni(ctxWith(db), { action: 'message', conversationId: first.conversationId, message: 'yes' })) as unknown as Res
    expect(again.gate).toBeUndefined()
    expect(offered(f).sort()).toEqual([...READ_TOOL_NAMES].sort())
    expect(again.steps).toEqual([])
  })

  it('"nahi" cancels the waiting task; nothing runs', async () => {
    const db = makeDb()
    const first = await proposeDelete(db)
    const f = vi.fn(async () => gem('x'))
    vi.stubGlobal('fetch', f)
    const res = (await handleGeni(ctxWith(db), { action: 'message', conversationId: first.conversationId, message: 'nahi' })) as unknown as Res
    expect(f).not.toHaveBeenCalled()
    expect(res.gate).toBe('reject')
    expect(res.steps[0].status).toBe('skipped')
    expect(db.tables.geni_task_executions.find((e) => e.id === first.executionId)?.status).toBe('cancelled')
  })

  it('an expired proposal is never executed by a late "yes"', async () => {
    const db = makeDb()
    const first = await proposeDelete(db)
    const row = db.tables.geni_task_executions.find((e) => e.id === first.executionId)!
    row.created_at = new Date(Date.now() - 2 * 3600_000).toISOString()
    vi.stubGlobal('fetch', vi.fn(async () => gem('x')))
    const res = (await handleGeni(ctxWith(db), { action: 'message', conversationId: first.conversationId, message: 'yes' })) as unknown as Res
    expect(res.gate).toBe('expired')
    expect(res.steps.every((s) => s.status !== 'ready')).toBe(true)
    expect(row.status).toBe('cancelled')
  })

  it('"Haan, lekin …" amends: the old plan is cancelled and a new one is planned with write tools', async () => {
    const db = makeDb()
    const first = await proposeDelete(db)
    const f = vi.fn(async () => gem('Updated plan.', [{ name: 'update_record', args: { module: 'Leads', recordId: 'rec_bilal', values: { Stage: 'Won' } } }]))
    vi.stubGlobal('fetch', f)
    const res = (await handleGeni(ctxWith(db), { action: 'message', conversationId: first.conversationId, message: 'Haan, lekin stage ka naam Won rakho' })) as unknown as Res
    expect(f).toHaveBeenCalledTimes(1)
    expect(offered(f)).toContain('update_record')
    expect(db.tables.geni_task_executions.find((e) => e.id === first.executionId)?.status).toBe('cancelled')
    expect(res.executionId).not.toBe(first.executionId)
    expect(res.steps.map((s) => s.tool)).toEqual(['update_record'])
  })
})

describe('Geni write authority', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('B: "explain sales opportunities" is answered with one model call and can never plan a change', async () => {
    const db = makeDb()
    const f = vi.fn(async () => gem('Sales opportunities are…', [{ name: 'create_record', args: { module: 'Deals', values: { Name: 'x' } } }]))
    vi.stubGlobal('fetch', f)
    const res = (await handleGeni(ctxWith(db), { action: 'message', message: 'explain sales opportunities' })) as unknown as Res
    expect(f).toHaveBeenCalledTimes(1)
    expect(offered(f)).not.toContain('create_record')
    expect(res.steps).toEqual([])
  })

  it('a hypothetical or a negated instruction is never a write', async () => {
    for (const message of ['what if I deleted all the leads?', "don't delete Sara", 'agar main saare leads delete kar dun to kya hoga?']) {
      const db = makeDb()
      const f = vi.fn(async () => gem('…', [{ name: 'delete_record', args: { module: 'Leads', recordId: 'r1' } }]))
      vi.stubGlobal('fetch', f)
      const res = (await handleGeni(ctxWith(db), { action: 'message', message })) as unknown as Res
      expect(offered(f), message).not.toContain('delete_record')
      expect(res.steps, message).toEqual([])
    }
  })

  it('discuss-only mode offers read tools only, even for a direct instruction, and persists per conversation', async () => {
    const db = makeDb()
    const f = vi.fn(async () => gem('In discuss-only mode I will explain.', [{ name: 'delete_record', args: { module: 'Leads', recordId: 'r1' } }]))
    vi.stubGlobal('fetch', f)
    const res = (await handleGeni(ctxWith(db), { action: 'message', message: 'delete the lead Bilal', discussOnly: true })) as unknown as Res & { discussOnly: boolean }
    expect(offered(f).sort()).toEqual([...READ_TOOL_NAMES].sort())
    expect(res.steps).toEqual([])
    expect(res.discussOnly).toBe(true)
    await handleGeni(ctxWith(db), { action: 'settings', conversationId: res.conversationId, discussOnly: true })
    const g = vi.fn(async () => gem('Still discussing.'))
    vi.stubGlobal('fetch', g)
    await handleGeni(ctxWith(db), { action: 'message', conversationId: res.conversationId, message: 'delete the lead Bilal' })
    expect(offered(g)).not.toContain('delete_record')
  })

  it('a direct instruction is offered the write tools and find_records for lookups', async () => {
    const db = makeDb()
    const f = vi.fn(async () => gem('ok'))
    vi.stubGlobal('fetch', f)
    await handleGeni(ctxWith(db), { action: 'message', message: "update Sara's stage to Contacted" })
    expect(offered(f)).toEqual(expect.arrayContaining(['update_record', 'find_records']))
  })
})
