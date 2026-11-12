import { NavLink, Outlet } from 'react-router-dom'

const NAV = [
  { to: '/', label: 'Flow map' },
  { to: '/settings', label: 'Settings' },
] as const

function navClass({ isActive }: { isActive: boolean }): string {
  return [
    'rounded-md px-3 py-1.5 text-sm transition-colors',
    isActive
      ? 'bg-[var(--fm-panel-2)] text-[var(--fm-text)]'
      : 'text-[var(--fm-muted)] hover:text-[var(--fm-text)]',
  ].join(' ')
}

export default function Layout() {
  return (
    <div className="flex h-full flex-col">
      <header
        className="shrink-0 border-b"
        style={{ borderColor: 'var(--fm-border)', background: 'var(--fm-bg)' }}
      >
        <div className="flex w-full flex-wrap items-center gap-3 px-4 py-2.5">
          <div className="mr-2 flex items-baseline gap-2">
            {/*
              This App's own name only. Upstream's TRADEMARKS.md forbids using their mark "as part
              of a product name", and the chrome of an App reads as product naming however the
              sentence is phrased — so the mark appears beside the name, not inside it.
            */}
            <span className="text-base font-semibold">Flow Map</span>
            <span className="text-xs" style={{ color: 'var(--fm-muted)' }}>
              for Cribl Stream
            </span>
          </div>
          <nav className="flex items-center gap-1">
            {NAV.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.to === '/'} className={navClass}>
                {item.label}
              </NavLink>
            ))}
          </nav>
        </div>
      </header>

      <main className="min-h-0 w-full flex-1">
        <Outlet />
      </main>
    </div>
  )
}
