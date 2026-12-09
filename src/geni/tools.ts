import { z } from 'zod'

/**
 * Geni's tool registry. Geni can only ever do what is listed here, and every entry maps to a REAL action:
 *   server tools run on the server against the user's own cloud data (credits, storage, files);
 *   client tools run in the browser through the app's real services, because the CRM workspace itself lives in the browser.
 * The model proposes tool calls; this registry decides what is allowed, validates the arguments, and says which calls need the
 * user's explicit confirmation (anything that deletes). Geni never reports an action as done until its result comes back.
 */
export type ToolKind = 'server' | 'client'

export interface GeniTool<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string
  description: string
  kind: ToolKind
  /** needs the user's explicit confirmation before it runs (deletions, irreversible or sensitive changes) */
  destructive: boolean
  schema: S
  /** JSON-schema `parameters` object sent to the model */
  parameters: Record<string, unknown>
  /** a short human sentence describing one call, shown on the confirmation card and in the step list */
  describe: (args: z.infer<S>) => string
}

const moduleRef = z.string().trim().min(1).max(120)
const values = z.record(z.string().max(120), z.union([z.string().max(2000), z.number(), z.boolean(), z.null()])).refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 40, 'between 1 and 40 fields')

const def = <S extends z.ZodTypeAny>(t: GeniTool<S>): GeniTool<S> => t

export const GENI_TOOLS = [
  def({
    name: 'list_modules',
    description: 'List the modules (tables) in the current workspace with their fields.',
    kind: 'client',
    destructive: false,
    schema: z.object({}),
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    describe: () => 'List the modules in this workspace',
  }),
  def({
    name: 'list_records',
    description: 'List the most recent records of one module.',
    kind: 'client',
    destructive: false,
    schema: z.object({ module: moduleRef, limit: z.number().int().min(1).max(20).default(10) }),
    parameters: { type: 'object', properties: { module: { type: 'string', description: 'Module name or id' }, limit: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['module'], additionalProperties: false },
    describe: (a) => `List up to ${a.limit} records in “${a.module}”`,
  }),
  def({
    name: 'find_records',
    description: 'Find records by name, part of a name, email, phone, id or any field value, across all modules or in one module. Use this (not list_records) to look up a specific person, company or deal; it searches every record, not only the latest ones.',
    kind: 'client',
    destructive: false,
    schema: z.object({ query: z.string().trim().max(200).default(''), module: moduleRef.optional(), limit: z.number().int().min(1).max(20).default(10) }),
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'Name, partial name, email, phone, id or value to look for' }, module: { type: 'string', description: 'Module name or id (optional)' }, limit: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['query'], additionalProperties: false },
    describe: (a) => `Find “${a.query}”${a.module ? ` in “${a.module}”` : ''}`,
  }),
  def({
    name: 'create_record',
    description: 'Create one record in a module. Use field names or labels as keys.',
    kind: 'client',
    destructive: false,
    schema: z.object({ module: moduleRef, values }),
    parameters: { type: 'object', properties: { module: { type: 'string', description: 'Module name or id' }, values: { type: 'object', description: 'Field name or label → value', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } } }, required: ['module', 'values'], additionalProperties: false },
    describe: (a) => `Create a record in “${a.module}” (${Object.keys(a.values).join(', ')})`,
  }),
  def({
    name: 'update_record',
    description: 'Change fields of one existing record.',
    kind: 'client',
    destructive: false,
    schema: z.object({ module: moduleRef, recordId: z.string().min(1).max(80), values }),
    parameters: { type: 'object', properties: { module: { type: 'string' }, recordId: { type: 'string' }, values: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } } }, required: ['module', 'recordId', 'values'], additionalProperties: false },
    describe: (a) => `Update record ${a.recordId} in “${a.module}” (${Object.keys(a.values).join(', ')})`,
  }),
  def({
    name: 'delete_record',
    description: 'Move one record to the trash. Requires the user to confirm.',
    kind: 'client',
    destructive: true,
    schema: z.object({ module: moduleRef, recordId: z.string().min(1).max(80) }),
    parameters: { type: 'object', properties: { module: { type: 'string' }, recordId: { type: 'string' } }, required: ['module', 'recordId'], additionalProperties: false },
    describe: (a) => `Delete record ${a.recordId} from “${a.module}”`,
  }),
  def({
    name: 'prepare_import',
    description:
      'Open an import preview that loads rows into a module. Nothing is saved until the user checks the column mapping and confirms. Give "attachment" (the file name) to load a table from an attached spreadsheet, CSV, JSON or XML file, or "rows" (at most 100) for records you read from an attached PDF, image or document. Give exactly one of the two.',
    kind: 'client',
    destructive: false,
    schema: z
      .object({
        module: moduleRef,
        attachment: z.string().trim().min(1).max(200).optional(),
        table: z.string().trim().max(120).optional(),
        rows: z.array(z.record(z.string().max(120), z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]))).min(1).max(100).optional(),
      })
      .refine((a) => (a.attachment !== undefined) !== (a.rows !== undefined), 'give either attachment or rows, not both'),
    parameters: {
      type: 'object',
      properties: {
        module: { type: 'string', description: 'Module name or id to import into' },
        attachment: { type: 'string', description: 'File name of an attached spreadsheet, CSV, JSON or XML file' },
        table: { type: 'string', description: 'Sheet or table name inside that file, when it has several' },
        rows: { type: 'array', description: 'Records read from a PDF, image or document: field name or label to value', items: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } } },
      },
      required: ['module'],
      additionalProperties: false,
    },
    describe: (a) => (a.attachment !== undefined ? `Prepare an import preview of “${a.attachment}” into “${a.module}”` : `Prepare an import preview of ${a.rows?.length ?? 0} extracted row${a.rows?.length === 1 ? '' : 's'} into “${a.module}”`),
  }),
  def({
    name: 'get_credit_balance',
    description: "Read the user's credit balance and upcoming expirations.",
    kind: 'server',
    destructive: false,
    schema: z.object({}),
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    describe: () => 'Check your credit balance',
  }),
  def({
    name: 'get_storage_usage',
    description: "Read how much cloud storage the user has used and has left.",
    kind: 'server',
    destructive: false,
    schema: z.object({}),
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    describe: () => 'Check your storage usage',
  }),
  def({
    name: 'list_files',
    description: "List the user's uploaded cloud files (names and sizes).",
    kind: 'server',
    destructive: false,
    schema: z.object({}),
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    describe: () => 'List your uploaded files',
  }),
] as const satisfies readonly GeniTool[]

export type GeniToolName = (typeof GENI_TOOLS)[number]['name']
export const toolByName = (name: string): GeniTool | undefined => (GENI_TOOLS as readonly GeniTool[]).find((t) => t.name === name)

export const toolsForModel = () => GENI_TOOLS.map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.parameters } }))

/** Compact view of the user's workspace that the browser sends as context (structure only, never record contents). */
export const WorkspaceContext = z.object({
  workspaceName: z.string().max(120).optional(),
  modules: z
    .array(z.object({ id: z.string().max(80), name: z.string().max(120), recordCount: z.number().int().min(0).optional(), fields: z.array(z.object({ name: z.string().max(80), label: z.string().max(120), type: z.string().max(40) })).max(40) }))
    .max(40)
    .default([]),
  /** the permissions of the person's role (absent = no role system: the owner); checked again per tool call on the server */
  permissions: z.record(z.string().max(40), z.boolean()).optional(),
})
export type WorkspaceContext = z.infer<typeof WorkspaceContext>

export type StepStatus = 'planned' | 'awaiting_confirmation' | 'ready' | 'running' | 'succeeded' | 'failed' | 'skipped'

export interface GeniStep {
  id: string
  tool: string
  args: Record<string, unknown>
  kind: ToolKind
  destructive: boolean
  summary: string
  status: StepStatus
  confirmed?: boolean
  result?: unknown
  error?: string
}

export const ReportBody = z.object({
  executionId: z.string().uuid(),
  results: z.array(z.object({ stepId: z.string().max(40), status: z.enum(['succeeded', 'failed']), result: z.unknown().optional(), error: z.string().max(400).optional() })).max(20),
})

/** Plain-language outcome built ONLY from recorded step results, so the final message can never claim more than happened. */
export function summariseOutcome(steps: readonly GeniStep[]): string {
  if (steps.length === 0) return ''
  const lines = steps.map((s) => {
    switch (s.status) {
      case 'succeeded':
        return `✓ ${s.summary}`
      case 'failed':
        return `✗ ${s.summary}${s.error ? ` — ${s.error}` : ''}`
      case 'skipped':
        return `– ${s.summary} (not done: you did not confirm it)`
      default:
        return `… ${s.summary} (not finished)`
    }
  })
  const ok = steps.filter((s) => s.status === 'succeeded').length
  const head = ok === steps.length ? 'All done.' : ok === 0 ? 'Nothing was changed.' : `${ok} of ${steps.length} steps finished.`
  return `${head}\n${lines.join('\n')}`
}
