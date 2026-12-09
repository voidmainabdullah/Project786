import { HeadContent, Outlet, Scripts, createRootRoute, Link } from '@tanstack/react-router'
import appCss from '../styles.css?url'
import { AppBoot, AppShell, ThemeApplier } from '#/components/layout/AppShell'
import { usePathname } from '#/components/layout/AppLink'
import { AuthGate } from '#/components/layout/AuthGate'
import { THEME_INIT_SCRIPT } from '#/stores/themeStore'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'GeniCRM' },
      { name: 'description', content: 'GeniCRM designs your CRM from a plain description: modules, fields, dashboards and workflows, stored privately in your browser.' },
      { name: 'color-scheme', content: 'light' },
      { name: 'theme-color', content: '#ffffff' },
      { property: 'og:title', content: 'GeniCRM' },
      { property: 'og:description', content: 'Describe your CRM and GeniCRM builds it.' },
      { property: 'og:type', content: 'website' },
    ],
    links: [
      { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/favicon-32.png' },
      { rel: 'icon', type: 'image/png', sizes: '64x64', href: '/favicon-64.png' },
      { rel: 'shortcut icon', href: '/favicon-32.png' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
      { rel: 'manifest', href: '/manifest.webmanifest' },
      { rel: 'stylesheet', href: appCss },
    ],
    scripts: [{ children: THEME_INIT_SCRIPT }],
  }),
  shellComponent: RootDocument,
  component: RootLayout,
  notFoundComponent: NotFound,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    // light is the default; the inline script in the head switches it to the saved choice before first paint
    <html lang="en" className="light" data-theme="light" style={{ colorScheme: 'light' }} suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}

const AUTH_PAGES = ['/login', '/signup', '/forgot-password']
// no session gate: the recovery / OAuth landing pages must work signed out AND mid-sign-in, and the previews are static
const BARE_PAGES = ['/reset-password', '/auth/callback', '/genius-preview', '/preview', '/preview-frame']

function RootLayout() {
  // "/preview/" is the same page as "/preview"
  const raw = usePathname()
  const path = raw.length > 1 ? raw.replace(/\/+$/, '') : raw
  if (AUTH_PAGES.includes(path)) return <AuthGate mode="auth"><ThemeApplier /><Outlet /></AuthGate>
  if (BARE_PAGES.includes(path)) return <><ThemeApplier /><Outlet /></>
  // public pages never redirect: the pricing page and shared forms work signed in or out
  if (path === '/pricing') return <AuthGate mode="public"><ThemeApplier /><Outlet /></AuthGate>
  // invitees book and manage bookings without an account
  if (path.startsWith('/book/') || path.startsWith('/booking/')) return <AuthGate mode="public"><ThemeApplier /><Outlet /></AuthGate>
  const isPublic = path.startsWith('/f/')
  return (
    <AuthGate mode={isPublic ? 'public' : 'app'}>
      <AppBoot>{isPublic ? <Outlet /> : <AppShell><Outlet /></AppShell>}</AppBoot>
    </AuthGate>
  )
}

// rendered inside RootLayout's Outlet, so the shell is already around it
function NotFound() {
  return (
    <div className="mx-auto max-w-md py-20 text-center">
      <div className="section-label">404</div>
      <h1 className="mt-2 text-xl font-medium">Page not found</h1>
      <p className="mt-1 text-[13px] text-muted">That page does not exist in GeniCRM.</p>
      <Link to="/genius" className="mt-5 inline-flex h-9 items-center rounded-lg bg-primary px-4 text-[13px] font-medium text-white hover:bg-primary-strong">Back to Studio</Link>
    </div>
  )
}
