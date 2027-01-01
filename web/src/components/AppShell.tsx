import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { Button, Drawer, Separator, Tooltip, useTheme } from '@heroui/react'
import { buttonVariants } from '@heroui/styles'
import {
  ArrowRightFromSquare,
  Bars,
  BranchesRight,
  Gear,
  House,
  Moon,
  Persons,
  PlugConnection,
  Route,
  BroadcastSignal,
  Server,
  ShieldCheck,
  Sun,
  ArrowsOppositeToDots,
} from '@gravity-ui/icons'
import type { IconType } from './common'

export type NavItem = { to: string; label: string; icon: IconType; end?: boolean }

export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: '机群',
    items: [
      { to: '/', label: '总览', icon: House, end: true },
      { to: '/nodes', label: '节点', icon: Server },
      { to: '/inbounds', label: '入站', icon: ArrowsOppositeToDots },
      { to: '/frp', label: 'FRP 穿透', icon: PlugConnection },
    ],
  },
  {
    label: '分发',
    items: [
      { to: '/subscriptions', label: '订阅', icon: BroadcastSignal },
      { to: '/users', label: '用户', icon: Persons },
      { to: '/chains', label: '代理链', icon: BranchesRight },
      { to: '/routes', label: '路由规则', icon: Route },
    ],
  },
  {
    label: '系统',
    items: [
      { to: '/certificates', label: '证书与域名', icon: ShieldCheck },
      { to: '/settings', label: '设置', icon: Gear },
    ],
  },
]

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav aria-label="主导航" className="flex flex-col gap-5">
      {NAV_GROUPS.map((group) => (
        <div key={group.label} className="flex flex-col gap-0.5">
          <div className="px-3 pb-1 text-xs font-medium text-muted">{group.label}</div>
          {group.items.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              onClick={onNavigate}
              className={({ isActive }) =>
                buttonVariants({
                  variant: isActive ? 'secondary' : 'ghost',
                  fullWidth: true,
                  className: `justify-start gap-3 ${isActive ? '' : 'text-muted hover:text-foreground'}`,
                })
              }
            >
              <Icon className="size-4" />
              {label}
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  )
}

function Brand() {
  const { resolvedTheme } = useTheme('system')
  return (
    <NavLink to="/" className="flex items-center gap-2.5 px-3 font-semibold">
      <img src={resolvedTheme === 'dark' ? '/logo-dark.png' : '/logo-light.png'} alt="" className="size-7" />
      Ladder Airport
    </NavLink>
  )
}

function ShellActions({ onLogout, loggingOut }: { onLogout: () => void; loggingOut: boolean }) {
  const { resolvedTheme, setTheme } = useTheme('system')
  const dark = resolvedTheme === 'dark'
  return (
    <div className="flex items-center gap-1">
      <Tooltip>
        <Button isIconOnly size="sm" variant="ghost" aria-label={dark ? '浅色模式' : '深色模式'} onPress={() => setTheme(dark ? 'light' : 'dark')}>
            {dark ? <Sun /> : <Moon />}
          </Button>
        <Tooltip.Content>{dark ? '浅色模式' : '深色模式'}</Tooltip.Content>
      </Tooltip>
      <Tooltip>
        <Button isIconOnly size="sm" variant="ghost" aria-label="退出登录" isPending={loggingOut} onPress={onLogout}>
            <ArrowRightFromSquare />
          </Button>
        <Tooltip.Content>退出登录</Tooltip.Content>
      </Tooltip>
    </div>
  )
}

export function AppShell({ onLogout, loggingOut, version }: { onLogout: () => void; loggingOut: boolean; version?: string }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const location = useLocation()

  useEffect(() => {
    const item = NAV_GROUPS.flatMap((g) => g.items).find((entry) =>
      entry.end ? location.pathname === entry.to : location.pathname.startsWith(entry.to),
    )
    document.title = item ? `${item.label} · Ladder Airport` : 'Ladder Airport'
  }, [location.pathname])

  return (
    <div className="min-h-screen bg-background text-foreground lg:grid lg:grid-cols-[15rem_1fr]">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen flex-col gap-6 border-r border-separator px-3 py-5 lg:flex">
        <Brand />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <NavList />
        </div>
        <Separator />
        <div className="flex items-center justify-between px-2">
          <span className="truncate text-xs text-muted">{version}</span>
          <ShellActions onLogout={onLogout} loggingOut={loggingOut} />
        </div>
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-separator bg-background/90 px-3 backdrop-blur lg:hidden">
        <div className="flex items-center gap-1">
          <Button isIconOnly size="sm" variant="ghost" aria-label="打开导航" onPress={() => setMenuOpen(true)}>
            <Bars />
          </Button>
          <Brand />
        </div>
        <ShellActions onLogout={onLogout} loggingOut={loggingOut} />
      </header>
      <Drawer.Backdrop isOpen={menuOpen} onOpenChange={setMenuOpen}>
        <Drawer.Content placement="left">
          <Drawer.Dialog className="w-72">
            <Drawer.CloseTrigger />
            <Drawer.Header>
              <Drawer.Heading>
                导航
              </Drawer.Heading>
            </Drawer.Header>
            <Drawer.Body>
              <NavList onNavigate={() => setMenuOpen(false)} />
            </Drawer.Body>
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>

      <main id="main" className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-8">
        <Outlet />
      </main>
    </div>
  )
}
