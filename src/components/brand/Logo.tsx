import { cn } from '#/utils/id'

export const BRAND_NAME = 'GeniCRM'

/**
 * The GeniCRM "G" mark. The artwork has a transparent background and light top edges, so it sits on a dark rounded tile and stays
 * legible on both light and dark surfaces. Pass `bare` on a surface that is already dark.
 */
export function LogoIcon({ size = 32, className, title, bare = false }: { size?: number; className?: string; title?: string; bare?: boolean }) {
  const art = size > 40 ? '/brand/geni-icon-512.png' : '/brand/geni-icon-64.png'
  const img = <img src={art} alt={title ?? ''} aria-hidden={title ? undefined : true} width={size} height={size} draggable={false} className={bare ? 'block size-full object-contain' : 'block size-[84%] object-contain'} />
  return (
    <span
      className={cn('inline-grid shrink-0 place-items-center overflow-hidden', !bare && 'rounded-[24%] bg-[#0b0b1a]', className)}
      style={{ width: size, height: size }}
      role={title ? 'img' : undefined}
      aria-label={title}
    >
      {img}
    </span>
  )
}

/** Icon + the name in live text: the white-outlined wordmark image is unreadable on light backgrounds, so light surfaces use this. */
export function Wordmark({ height = 32, className }: { height?: number; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5 text-fg', className)}>
      <LogoIcon size={height} title={BRAND_NAME} />
      <span className="font-semibold tracking-tight" style={{ fontSize: Math.round(height * 0.62), lineHeight: 1 }}>{BRAND_NAME}</span>
    </span>
  )
}

/** The full supplied logo (mark + outlined wordmark). Only for dark surfaces. */
export function LogoFull({ height = 32, className }: { height?: number; className?: string }) {
  return <img src="/brand/geni-logo.png" alt={BRAND_NAME} height={height} style={{ height, width: 'auto' }} draggable={false} className={cn('block', className)} />
}
