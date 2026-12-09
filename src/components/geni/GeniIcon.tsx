import { useId } from 'react'
import { cn } from '#/utils/id'

/**
 * Geni's mark: a glassy orb with a four-point spark at its heart and a small satellite on a slow orbit.
 * Pure SVG + CSS (see .geni-* in styles.css). `active` quickens the orbit while Geni is working; reduced-motion users get a still icon.
 */
export function GeniIcon({ size = 28, active = false, className }: { size?: number; active?: boolean; className?: string }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" className={cn('geni-icon shrink-0', active && 'geni-active', className)} aria-hidden>
      <defs>
        <radialGradient id={`go${id}`} cx="35%" cy="28%" r="85%">
          <stop offset="0" stopColor="#67e8f9" />
          <stop offset="0.55" stopColor="#6366f1" />
          <stop offset="1" stopColor="#7c3aed" />
        </radialGradient>
      </defs>
      <circle cx="20" cy="20" r="14" fill={`url(#go${id})`} className="geni-orb" />
      <ellipse cx="15.5" cy="12.5" rx="6" ry="3" fill="#fff" opacity="0.22" transform="rotate(-25 15.5 12.5)" />
      <path className="geni-spark" d="M20 11.5c.6 4.6 2.4 6.4 7 7-4.6.6-6.4 2.4-7 7-.6-4.6-2.4-6.4-7-7 4.6-.6 6.4-2.4 7-7z" fill="#fff" />
      <g className="geni-orbit">
        <circle cx="20" cy="2.6" r="2.1" fill="#a5b4fc" />
      </g>
    </svg>
  )
}
