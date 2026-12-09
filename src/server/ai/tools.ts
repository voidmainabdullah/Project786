import { z } from 'zod'
import { GENI_TOOLS, toolByName, type GeniTool } from '#/geni/tools'
import type { PermissionKey } from '#/types'
import { neutralise } from './injection'

/**
 * The safe-tool gate in front of Geni's registry (src/geni/tools.ts). A model's tool call runs only when:
 *   1. the tool is on the whitelist (the registry, nothing else);
 *   2. the arguments are a JSON object with ONLY the declared keys (unknown keys are rejected, not dropped);
 *   3. limits are clamped (list sizes, row counts) and the strict zod schema accepts them;
 *   4. the caller's role allows it (same permission keys as the browser's currentRole(); no role = workspace owner).
 * Tool output is sanitised before it can reach the model again: instruction-like text is neutralised (and reported), strings,
 * arrays and depth are capped.
 */
export const TOOL_PERMISSION: Record<string, PermissionKey | null> = {
  list_modules: 'viewModules',
  list_records: 'viewModules',
  find_records: 'viewModules',
  create_record: 'createRecords',
  update_record: 'editRecords',
  delete_record: 'deleteRecords',
  prepare_import: 'createRecords',
  get_credit_balance: null,
  get_storage_usage: null,
  list_files: null,
}

export const SAFE_TOOL_NAMES: ReadonlySet<string> = new Set(GENI_TOOLS.map((t) => t.name).filter((n) => n in TOOL_PERMISSION))

/** the permissions the browser declared for the person's role (validated shape; a missing key means "not granted") */
export const Permissions = z.record(z.string().max(40), z.boolean())
export type Permissions = Partial<Record<PermissionKey, boolean>>

export interface Caller {
  /** verified tenant id (never from the request) */
  tenantId: string
  /** undefined = no role system in this workspace (the owner): everything the registry offers is allowed */
  permissions?: Permissions
}

export type ToolCheck =
  | { ok: true; tool: GeniTool; args: Record<string, unknown> }
  | { ok: false; reason: 'unknown_tool' | 'bad_args' | 'unknown_args' | 'forbidden' | 'no_tenant'; message: string; tool?: GeniTool }

const LIMITS: Record<string, (a: Record<string, unknown>) => void> = {
  list_records: (a) => {
    if (typeof a.limit === 'number' && Number.isFinite(a.limit)) a.limit = Math.min(20, Math.max(1, Math.trunc(a.limit)))
  },
  find_records: (a) => {
    if (typeof a.limit === 'number' && Number.isFinite(a.limit)) a.limit = Math.min(20, Math.max(1, Math.trunc(a.limit)))
  },
  prepare_import: (a) => {
    if (Array.isArray(a.rows)) a.rows = a.rows.slice(0, 100)
  },
}

export function authorizeToolCall(call: { name: string; arguments: string | Record<string, unknown> }, caller: Caller): ToolCheck {
  if (!caller.tenantId) return { ok: false, reason: 'no_tenant', message: 'No verified tenant for this call.' }
  const tool = SAFE_TOOL_NAMES.has(call.name) ? toolByName(call.name) : undefined
  if (!tool) return { ok: false, reason: 'unknown_tool', message: 'Geni does not have that ability.' }
  let raw: unknown
  try {
    raw = typeof call.arguments === 'string' ? JSON.parse(call.arguments || '{}') : call.arguments
  } catch {
    return { ok: false, reason: 'bad_args', message: 'The request for this step was incomplete.', tool }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'bad_args', message: 'The request for this step was incomplete.', tool }
  const allowed = new Set(Object.keys(((tool.parameters as { properties?: Record<string, unknown> }).properties ?? {})))
  const extra = Object.keys(raw).filter((k) => !allowed.has(k))
  if (extra.length) return { ok: false, reason: 'unknown_args', message: `This step asked for something Geni cannot do (${extra.slice(0, 3).join(', ')}).`, tool }
  const args = structuredClone(raw) as Record<string, unknown>
  LIMITS[tool.name]?.(args)
  const parsed = tool.schema.safeParse(args)
  if (!parsed.success) return { ok: false, reason: 'bad_args', message: 'The request for this step was incomplete.', tool }
  const perm = TOOL_PERMISSION[tool.name]
  if (perm && caller.permissions && !caller.permissions[perm]) return { ok: false, reason: 'forbidden', message: 'Your role does not allow this action.', tool }
  return { ok: true, tool, args: parsed.data as Record<string, unknown> }
}

export interface Sanitised {
  value: unknown
  flags: string[]
}

/** Deep copy of a tool result that is safe to show the model: neutralised strings, bounded size and depth. */
export function sanitizeToolOutput(value: unknown, o: { maxString?: number; maxItems?: number; maxDepth?: number } = {}): Sanitised {
  const flags = new Set<string>()
  const maxString = o.maxString ?? 2000
  const maxItems = o.maxItems ?? 50
  const maxDepth = o.maxDepth ?? 6
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') {
      const n = neutralise(v.length > maxString ? `${v.slice(0, maxString)}…` : v)
      n.patterns.forEach((p) => flags.add(p))
      return n.text
    }
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return v
    if (depth >= maxDepth) return '[nested data omitted]'
    if (Array.isArray(v)) return v.slice(0, maxItems).map((x) => walk(x, depth + 1))
    if (typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, maxItems)) out[neutralise(k.slice(0, 120)).text] = walk(x, depth + 1)
      return out
    }
    return undefined
  }
  return { value: walk(value, 0), flags: [...flags] }
}
