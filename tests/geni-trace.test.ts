import { describe, expect, it } from 'vitest'
import { buildTrace, geniSummary, planSentences, reconcileSteps, stepStatus, stepToNode } from '#/geni/geniTrace'
import type { GeniStep } from '#/geni/tools'

const step = (over: Partial<GeniStep>): GeniStep => ({ id: 's1', tool: 'create_record', args: {}, kind: 'client', destructive: false, summary: 'Create a contact', status: 'planned', ...over }) as GeniStep

describe('geni trace', () => {
  it('maps step statuses to rail statuses', () => {
    expect(stepStatus({ status: 'succeeded' })).toBe('completed')
    expect(stepStatus({ status: 'skipped' })).toBe('completed')
    expect(stepStatus({ status: 'failed' })).toBe('failed')
    expect(stepStatus({ status: 'running' })).toBe('running')
    expect(stepStatus({ status: 'ready' })).toBe('running')
    expect(stepStatus({ status: 'awaiting_confirmation' })).toBe('pending')
  })

  it('shows the written values of a create as added diff rows', () => {
    const n = stepToNode(step({ status: 'succeeded', args: { module: 'Contacts', values: { Name: 'Ada', Email: 'ada@x.io' } }, result: { title: 'Ada' } }))
    expect(n.diffRows?.map((r) => r.text)).toEqual(['Name: Ada', 'Email: ada@x.io'])
    expect(n.add).toBe(2)
    expect(n.secondary).toBe('Ada')
  })

  it('marks a delete as a removed row and explains a failure and a pending confirmation', () => {
    const del = stepToNode(step({ tool: 'delete_record', destructive: true, status: 'awaiting_confirmation', args: { module: 'Deals', recordId: 'r1' } }))
    expect(del.del).toBe(1)
    expect(del.details?.at(-1)?.text).toMatch(/confirmation/)
    const bad = stepToNode(step({ status: 'failed', error: 'Missing required field' }))
    expect(bad.status).toBe('failed')
    expect(bad.details?.at(-1)).toEqual({ text: 'Missing required field', tone: 'error' })
  })

  it('builds a reasoning node from the real plan text and measured time, then attachments, then steps', () => {
    const nodes = buildTrace({ planText: 'I will add the contact. Then link it.', steps: [step({})], attachments: [{ name: 'leads.csv' }], planMs: 2400 })
    expect(nodes.map((n) => n.type)).toEqual(['reasoning', 'tool', 'tool'])
    expect(nodes[0].sentences).toEqual(['I will add the contact.', 'Then link it.'])
    expect(nodes[0].durationSeconds).toBeCloseTo(2.4)
    expect(nodes[1].secondary).toBe('leads.csv')
    expect(planSentences('')).toEqual([])
  })

  it('takes final statuses for a reloaded plan from the outcome message', () => {
    const steps = [step({ id: 'a', summary: 'Create a contact' }), step({ id: 'b', summary: 'Delete deal Acme' }), step({ id: 'c', summary: 'Update company' })]
    const outcome = ['Done with 1 problem', '✓ Create a contact', '✗ Delete deal Acme — Not allowed', '– Update company (not done)'].join('\n')
    const out = reconcileSteps(steps, outcome)
    expect(out.map((s) => s.status)).toEqual(['succeeded', 'failed', 'skipped'])
    expect(out[1].error).toBe('Not allowed')
    expect(reconcileSteps(steps, undefined)).toBe(steps)
  })

  it('summarises what a turn really did', () => {
    expect(geniSummary([step({ status: 'succeeded' }), step({ status: 'succeeded' }), step({ tool: 'list_modules', status: 'succeeded' })], 1)).toMatch(/read 1 file.*created 2 records.*checked 1 source/)
  })
})
