import { describe, expect, it } from 'vitest'
import { GENI_TOOLS, ReportBody, summariseOutcome, toolByName, toolsForModel, type GeniStep } from '#/geni/tools'
import { DEFAULT_STRONG } from '#/genius/ai/models'
import { missingForAi, readConfig } from '#/server/env'
import { GeniBody, callModel, geminiFunctionDeclarations, toGeminiContents } from '#/server/geni'

const step = (over: Partial<GeniStep>): GeniStep => ({ id: 's1', tool: 'create_record', args: {}, kind: 'client', destructive: false, summary: 'Create a record', status: 'succeeded', ...over })

describe('Geni tool registry', () => {
  it('only deletions need confirmation; every tool has a schema and description', () => {
    expect(GENI_TOOLS.filter((t) => t.destructive).map((t) => t.name)).toEqual(['delete_record'])
    for (const t of GENI_TOOLS) {
      expect(t.description.length).toBeGreaterThan(10)
      expect(typeof (t.describe as (a: unknown) => string)(t.schema.parse(t.name === 'list_records' ? { module: 'a' } : t.name === 'create_record' ? { module: 'a', values: { x: 1 } } : t.name === 'update_record' ? { module: 'a', recordId: 'r', values: { x: 1 } } : t.name === 'delete_record' ? { module: 'a', recordId: 'r' } : t.name === 'prepare_import' ? { module: 'a', attachment: 'f.xlsx' } : {}))).toBe('string')
    }
    expect(toolsForModel()).toHaveLength(GENI_TOOLS.length)
  })
  it('unknown tools are not available', () => {
    expect(toolByName('drop_database')).toBeUndefined()
    expect(toolByName('delete_record')?.kind).toBe('client')
  })
  it('validates tool arguments', () => {
    const create = toolByName('create_record')!
    expect(create.schema.safeParse({ module: 'Contacts', values: { name: 'Ada' } }).success).toBe(true)
    expect(create.schema.safeParse({ module: 'Contacts', values: {} }).success).toBe(false)
    expect(create.schema.safeParse({ values: { a: 1 } }).success).toBe(false)
    expect(toolByName('list_records')!.schema.parse({ module: 'x' })).toEqual({ module: 'x', limit: 10 })
  })
})

describe('Geni never claims an unperformed action', () => {
  it('builds its outcome only from recorded results', () => {
    expect(summariseOutcome([])).toBe('')
    const all = summariseOutcome([step({}), step({ id: 's2', summary: 'List files', status: 'succeeded' })])
    expect(all.startsWith('All done.')).toBe(true)
    const mixed = summariseOutcome([step({}), step({ id: 's2', summary: 'Delete record r', status: 'failed', error: 'Not found' })])
    expect(mixed).toContain('1 of 2 steps finished.')
    expect(mixed).toContain('✗ Delete record r — Not found')
    const none = summariseOutcome([step({ status: 'failed', error: 'x' })])
    expect(none.startsWith('Nothing was changed.')).toBe(true)
  })
  it('a declined deletion is reported as not done', () => {
    const out = summariseOutcome([step({ tool: 'delete_record', summary: 'Delete record r', status: 'skipped', destructive: true })])
    expect(out).toContain('not done')
    expect(out.startsWith('Nothing was changed.')).toBe(true)
  })
  it('a step that never finished is not reported as done', () => {
    expect(summariseOutcome([step({ status: 'ready' })])).toContain('(not finished)')
  })
})

describe('Geni request validation', () => {
  it('accepts the four actions and rejects junk', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    expect(GeniBody.safeParse({ action: 'message', message: 'hi' }).success).toBe(true)
    expect(GeniBody.safeParse({ action: 'message', message: '   ' }).success).toBe(false)
    expect(GeniBody.safeParse({ action: 'confirm', executionId: id, stepIds: ['s1'] }).success).toBe(true)
    expect(GeniBody.safeParse({ action: 'cancel', executionId: id }).success).toBe(true)
    expect(GeniBody.safeParse({ action: 'report', executionId: id, results: [{ stepId: 's1', status: 'succeeded' }] }).success).toBe(true)
    expect(GeniBody.safeParse({ action: 'report', executionId: id, results: [{ stepId: 's1', status: 'maybe' }] }).success).toBe(false)
    expect(GeniBody.safeParse({ action: 'delete_everything' }).success).toBe(false)
    expect(ReportBody.safeParse({ executionId: 'not-a-uuid', results: [] }).success).toBe(false)
  })
})

describe('Geni config is Gemini only', () => {
  it('needs only GEMINI_API_KEY; GEMINI_MODEL is optional and falls back to the Studio default', () => {
    const none = readConfig({})
    expect(missingForAi(none)).toEqual(['GEMINI_API_KEY'])
    const ok = readConfig({ GEMINI_API_KEY: ' key ' })
    expect(missingForAi(ok)).toEqual([])
    expect(ok.ai).toEqual({ apiKey: 'key', model: DEFAULT_STRONG })
    expect(readConfig({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-3.5-flash' }).ai.model).toBe('gemini-3.5-flash')
    expect(readConfig({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'bad model!' }).ai.model).toBe(DEFAULT_STRONG)
  })
  it('the old OpenAI-compatible variables are ignored', () => {
    const c = readConfig({ AI_API_KEY: 'x', AI_MODEL: 'gpt', AI_BASE_URL: 'https://api.openai.com/v1' })
    expect(missingForAi(c)).toEqual(['GEMINI_API_KEY'])
    expect(JSON.stringify(c.ai)).not.toContain('openai')
  })
  it('reads the environment when called, not when the module loads', () => {
    const p = (globalThis as { process: { env: Record<string, string | undefined> } }).process
    const before = p.env.GEMINI_API_KEY
    try {
      p.env.GEMINI_API_KEY = 'late-secret'
      expect(readConfig().ai.apiKey).toBe('late-secret')
      p.env.GEMINI_API_KEY = ''
      expect(readConfig().ai.apiKey).toBe('')
    } finally {
      if (before === undefined) delete p.env.GEMINI_API_KEY
      else p.env.GEMINI_API_KEY = before
    }
  })
})

describe('Geni model call (Gemini generateContent with function calling)', () => {
  const ai = { apiKey: 'secret-key-123', model: 'gemini-test-model' }
  const fast = { sleep: async () => {} }
  const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
  it('sends function declarations, parses functionCall parts, and keeps the key in the header only', async () => {
    let seen: { url: string; init: RequestInit } | undefined
    const f = (async (url: string, init: RequestInit) => {
      seen = { url, init }
      return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }, { functionCall: { name: 'list_modules', args: {} } }, { functionCall: { name: 'list_records', args: { module: 'Tenants', limit: 5 } } }] } }] }))
    }) as unknown as typeof fetch
    const out = await callModel(ai, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }], f)
    expect(out).toEqual({ content: 'ok', toolCalls: [{ name: 'list_modules', arguments: '{}' }, { name: 'list_records', arguments: '{"module":"Tenants","limit":5}' }] })
    expect(seen?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-test-model:generateContent')
    const body = JSON.parse(String(seen?.init.body))
    expect(JSON.stringify(body)).not.toContain('secret-key-123')
    expect(body.systemInstruction.parts[0].text).toBe('sys')
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'hi' }] }])
    expect(body.toolConfig.functionCallingConfig.mode).toBe('AUTO')
    expect(body.tools[0].functionDeclarations.map((d: { name: string }) => d.name)).toEqual(GENI_TOOLS.map((t) => t.name))
    expect(JSON.stringify(body)).not.toContain('chat/completions')
    const headers = seen?.init.headers as Record<string, string>
    expect(headers['x-goog-api-key']).toBe('secret-key-123')
    expect(headers.authorization).toBeUndefined()
  })
  it('function declarations use only schema keywords Gemini accepts (no type lists)', () => {
    const walk = (n: unknown, fn: (o: Record<string, unknown>) => void) => {
      if (Array.isArray(n)) n.forEach((x) => walk(x, fn))
      else if (n && typeof n === 'object') {
        fn(n as Record<string, unknown>)
        Object.values(n).forEach((x) => walk(x, fn))
      }
    }
    for (const d of geminiFunctionDeclarations()) walk(d.parametersJsonSchema, (o) => expect(Array.isArray(o.type)).toBe(false))
    const create = geminiFunctionDeclarations().find((d) => d.name === 'create_record') as { parametersJsonSchema: { properties: { values: { additionalProperties: { anyOf: { type: string }[] } } } } }
    expect(create.parametersJsonSchema.properties.values.additionalProperties.anyOf.map((x) => x.type)).toEqual(['string', 'number', 'boolean', 'null'])
  })
  it('turns chat history into alternating user/model turns that start with the user', () => {
    const { system, contents } = toGeminiContents([
      { role: 'system', content: 'S' },
      { role: 'assistant', content: 'stray first' },
      { role: 'user', content: 'a' },
      { role: 'user', content: 'b' },
      { role: 'assistant', content: 'c' },
      { role: 'user', content: '   ' },
      { role: 'user', content: 'd' },
    ])
    expect(system).toBe('S')
    expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user'])
    expect(contents[0].parts).toEqual([{ text: 'a\n\nb' }])
  })
  it('sends PDFs and images as inlineData parts after the text of the user turn, and never on model turns', () => {
    const inline = [{ mimeType: 'application/pdf', data: 'QUJD' }]
    const { contents } = toGeminiContents([
      { role: 'user', content: 'first', inline },
      { role: 'user', content: 'second' },
      { role: 'assistant', content: 'reply', inline },
    ])
    expect(contents[0].parts).toEqual([{ text: 'first\n\nsecond' }, { inlineData: { mimeType: 'application/pdf', data: 'QUJD' } }])
    expect(contents[1].parts).toEqual([{ text: 'reply' }])
  })
  it('retries once without the thinking hint when the model refuses it', async () => {
    const bodies: Record<string, unknown>[] = []
    const f = (async (_u: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body))
      bodies.push(b)
      if (b.generationConfig.thinkingConfig) return new Response(JSON.stringify({ error: { message: 'Unknown name "thinkingLevel": thinking is not supported' } }), { status: 400 })
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'fine' }] } }] }))
    }) as unknown as typeof fetch
    const out = await callModel(ai, [{ role: 'user', content: 'hi' }], f)
    expect(out.content).toBe('fine')
    expect(bodies).toHaveLength(2)
  })
  it('maps provider failures to clear, key-free errors', async () => {
    await expect(callModel(ai, [{ role: 'user', content: 'x' }], reply({}, 401))).rejects.toMatchObject({ code: 'ai_rejected' })
    await expect(callModel(ai, [{ role: 'user', content: 'x' }], reply({}, 403))).rejects.toMatchObject({ code: 'ai_rejected' })
    await expect(callModel(ai, [{ role: 'user', content: 'x' }], reply({ error: { message: 'API key not valid. Please pass a valid API key.' } }, 400))).rejects.toMatchObject({ code: 'ai_rejected' })
    await expect(callModel(ai, [{ role: 'user', content: 'x' }], reply({}, 429), fast)).rejects.toMatchObject({ code: 'ai_busy' })
    await expect(callModel(ai, [{ role: 'user', content: 'x' }], reply({}, 500), fast)).rejects.toMatchObject({ code: 'ai_unavailable' })
    await expect(callModel(ai, [{ role: 'user', content: 'x' }], reply({ candidates: [] }), fast)).rejects.toMatchObject({ code: 'ai_unavailable' })
    await expect(callModel(ai, [{ role: 'user', content: 'x' }], reply({ promptFeedback: { blockReason: 'SAFETY' } }))).rejects.toMatchObject({ code: 'ai_unavailable' })
    const boom = (async () => { throw new Error('boom secret-key-123') }) as unknown as typeof fetch
    const e = await callModel(ai, [{ role: 'user', content: 'x' }], boom, fast).catch((x) => x)
    expect(e).toMatchObject({ code: 'ai_unavailable' })
    expect(String(e.message)).not.toContain('secret-key-123')
    await expect(callModel(ai, [], reply({}))).rejects.toMatchObject({ code: 'bad_request' })
  })
})
