import type { PreviewTarget } from '#/genius/preview/world'

/**
 * What can be pointed at in the preview frame, found from the DOM.
 *
 * The real components carry `data-geni-*` markers (module pages, nav rows, forms, form fields, table headers, view tabs, dashboard
 * widgets); anything else that shows words (a heading, a label, a button, a nav item, a tab) is a text target. A marker with
 * `data-geni-atomic` is a unit: the words inside a field or a nav row belong to it instead of being separate text targets.
 * `chainAt` returns the innermost target first and every enclosing one after it, so the person can step outwards ("select
 * parent") from a heading to its module, or from a field to its form.
 */
export interface ChainItem {
  target: PreviewTarget
  el: Element
  /** what the hover tag and the action bar say: "Module: Tenants", "Text: Heading" */
  display: string
}

const MARKED = '[data-geni-kind]'
const UI = '[data-geni-ui]'
const TEXT_OWNER = 'button,a,label,h1,h2,h3,h4,h5,h6,th,[role="tab"],[role="button"],[role="menuitem"]'
const SKIP_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'TD', 'SCRIPT', 'STYLE', 'svg', 'path', 'CANVAS'])

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

/** The words an element shows itself (not its children's). */
export function ownText(el: Element): string {
  let s = ''
  el.childNodes.forEach((n) => {
    if (n.nodeType === 3) s += n.textContent ?? ''
  })
  return squash(s)
}

export function roleOf(el: Element): string {
  const tag = el.tagName
  const role = el.getAttribute('role')
  if (/^H[1-6]$/.test(tag)) return 'Heading'
  if (role === 'tab') return 'Tab'
  if (tag === 'BUTTON' || role === 'button' || role === 'menuitem') return 'Button'
  if (tag === 'A') return 'Link'
  if (tag === 'LABEL') return 'Label'
  if (tag === 'TH') return 'Column title'
  if (tag === 'P') return 'Paragraph'
  return 'Text'
}

const attrOf = (el: Element, name: string) => el.closest(`[${name}]`)?.getAttribute(name) ?? undefined

function context(el: Element) {
  return {
    moduleId: attrOf(el, 'data-geni-module') || undefined,
    formId: attrOf(el, 'data-geni-form') || undefined,
  }
}

function markedItem(el: Element): ChainItem | null {
  const kind = el.getAttribute('data-geni-kind') as PreviewTarget['kind'] | null
  if (!kind || !['module', 'form', 'field', 'widget'].includes(kind)) return null
  const raw = el.getAttribute('data-geni-label') ?? kind
  const cut = raw.indexOf(': ')
  const role = cut > 0 ? raw.slice(0, cut) : kind[0].toUpperCase() + kind.slice(1)
  const label = cut > 0 ? raw.slice(cut + 2) : raw
  const ctx = context(el)
  const target: PreviewTarget = { kind, label, role, moduleId: el.getAttribute('data-geni-module') || ctx.moduleId }
  if (kind === 'form') target.formId = el.getAttribute('data-geni-form') || undefined
  else target.formId = ctx.formId
  if (kind === 'field') target.fieldId = el.getAttribute('data-geni-field') || undefined
  if (kind === 'widget') target.widgetId = el.getAttribute('data-geni-widget') || undefined
  return { target, el, display: `${role}: ${label}` }
}

function textItem(start: Element): ChainItem | null {
  if (start.closest(`${UI},[data-geni-skip]`)) return null
  // the nearest element that shows words of its own, at most a few levels up
  let leaf: Element | null = start
  for (let i = 0; leaf && i < 4; i++, leaf = leaf.parentElement) {
    if (SKIP_TAGS.has(leaf.tagName)) return null
    if (ownText(leaf)) break
  }
  if (!leaf || !ownText(leaf)) return null
  if (leaf.closest('td,[data-geni-atomic]')) return null
  const owner = leaf.closest(TEXT_OWNER)
  const el = owner && !owner.closest('td') ? owner : leaf
  if (el.closest('td,[data-geni-atomic]')) return null
  const text = squash(el.textContent ?? '')
  if (!text) return null
  const role = roleOf(el)
  const ctx = context(el)
  return { target: { kind: 'text', label: clip(text, 120), text: clip(text, 400), role, moduleId: ctx.moduleId, formId: ctx.formId }, el, display: `Text: ${role}` }
}

export const targetKey = (t: PreviewTarget) => [t.kind, t.moduleId ?? '', t.formId ?? '', t.fieldId ?? '', t.widgetId ?? '', t.kind === 'text' ? (t.text ?? '').toLowerCase() : ''].join('|')

/** Every target under a point, innermost first. Empty for the preview's own overlay. */
export function chainAt(start: Element | null): ChainItem[] {
  if (!start || start.closest(UI)) return []
  const out: ChainItem[] = []
  const seen = new Set<string>()
  const add = (i: ChainItem | null) => {
    if (!i) return
    const k = targetKey(i.target)
    if (seen.has(k)) return
    seen.add(k)
    out.push(i)
  }
  add(textItem(start))
  for (let n: Element | null = start; n; n = n.parentElement) if (n.matches(MARKED)) add(markedItem(n))
  return out
}

/** The label a target is shown with once it is only data (no element at hand). */
export function displayOf(t: PreviewTarget): string {
  return t.kind === 'text' ? `Text: ${t.role ?? 'Text'}` : `${t.role ?? t.kind[0].toUpperCase() + t.kind.slice(1)}: ${t.label}`
}

const esc = (v: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v.replace(/["\\]/g, '\\$&'))

const visible = (el: Element) => {
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0
}

/** Find the element a target is drawn as right now (a refresh re-renders everything, so elements are looked up again). Null when it is not on screen. */
export function locateTarget(t: PreviewTarget, root: ParentNode = document): Element | null {
  const all = (sel: string) => [...root.querySelectorAll(sel)].filter(visible)
  // a modal is rendered last and sits on top: prefer the last match
  const best = (list: Element[], ok?: (e: Element) => boolean) => {
    const scoped = ok ? list.filter(ok) : list
    return (scoped.length ? scoped : list).at(-1) ?? null
  }
  switch (t.kind) {
    case 'module':
      return t.moduleId ? best(all(`[data-geni-kind="module"][data-geni-module="${esc(t.moduleId)}"]`)) : null
    case 'form': {
      if (t.formId) {
        const hit = best(all(`[data-geni-kind="form"][data-geni-form="${esc(t.formId)}"]`))
        if (hit) return hit
      }
      return t.moduleId ? best(all(`[data-geni-kind="form"][data-geni-module="${esc(t.moduleId)}"]`)) : best(all('[data-geni-kind="form"]'))
    }
    case 'field': {
      if (!t.fieldId) return null
      const list = all(`[data-geni-kind="field"][data-geni-field="${esc(t.fieldId)}"]`)
      return best(list, (e) => !t.moduleId || attrOf(e, 'data-geni-module') === t.moduleId)
    }
    case 'widget':
      return t.widgetId ? best(all(`[data-geni-kind="widget"][data-geni-widget="${esc(t.widgetId)}"]`)) : null
    case 'text': {
      const want = squash(t.text ?? t.label).toLowerCase()
      if (!want) return null
      const hits = [...root.querySelectorAll(`${TEXT_OWNER},span,p,div,li`)].filter((e) => !e.closest(UI) && visible(e) && squash(e.textContent ?? '').toLowerCase() === want && !e.closest('td'))
      // the outermost match is the element the person saw as one piece of text; skip wrappers that merely contain it
      return hits.find((e) => !hits.some((o) => o !== e && e.contains(o) && o.tagName !== 'SPAN')) ?? hits[0] ?? null
    }
  }
}
