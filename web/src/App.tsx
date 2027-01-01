import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Navigate, Route, Routes, useHref, useLocation, useNavigate } from 'react-router-dom'
import { RouterProvider } from 'react-aria-components'
import { Button, Spinner, Toast, toast } from '@heroui/react'
import { ApiError, AUTH_EXPIRED_EVENT, getMeta, listNodes, logout } from './api/client'
import { AppShell } from './components/AppShell'
import { ConfirmHost } from './components/confirm'
import { errorText } from './components/common'

const Login = lazy(() => import('./pages/Login'))
const Overview = lazy(() => import('./pages/Overview'))
const Nodes = lazy(() => import('./pages/Nodes'))
const NodeDetail = lazy(() => import('./pages/NodeDetail'))
const Inbounds = lazy(() => import('./pages/Inbounds'))
const FRP = lazy(() => import('./pages/FRP'))
const Subscriptions = lazy(() => import('./pages/Subscriptions'))
const Users = lazy(() => import('./pages/Users'))
const Chains = lazy(() => import('./pages/Chains'))
const RoutePlans = lazy(() => import('./pages/RoutePlans'))
const Certificates = lazy(() => import('./pages/Certificates'))
const Settings = lazy(() => import('./pages/Settings'))

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4 text-center">{children}</div>
}

function Protected() {
  const navigate = useNavigate()
  const location = useLocation()
  const [state, setState] = useState<'checking' | 'ok' | 'error'>('checking')
  const [bootError, setBootError] = useState('')
  const [version, setVersion] = useState<string>()
  const [loggingOut, setLoggingOut] = useState(false)

  const toLogin = useCallback(() => {
    const next = `${location.pathname}${location.search}`
    navigate(`/login?next=${encodeURIComponent(next)}`, { replace: true })
  }, [location.pathname, location.search, navigate])

  const check = useCallback(async () => {
    setState('checking')
    try {
      await listNodes()
      setState('ok')
      getMeta()
        .then((meta) => setVersion(meta.panel_version))
        .catch(() => undefined)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        toLogin()
        return
      }
      setBootError(errorText(err, '无法连接控制面'))
      setState('error')
    }
  }, [])

  useEffect(() => {
    void check()
  }, [check])

  useEffect(() => {
    window.addEventListener(AUTH_EXPIRED_EVENT, toLogin)
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, toLogin)
  }, [toLogin])

  async function onLogout() {
    setLoggingOut(true)
    try {
      await logout()
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) {
        toast.danger(errorText(err, '退出登录失败'))
        setLoggingOut(false)
        return
      }
    }
    navigate('/login', { replace: true })
  }

  if (state === 'checking') {
    return (
      <Centered>
        <Spinner />
      </Centered>
    )
  }
  if (state === 'error') {
    return (
      <Centered>
        <p className="font-semibold">无法连接控制面</p>
        <p className="max-w-md text-sm text-muted">{bootError}</p>
        <Button onPress={() => void check()}>重试</Button>
      </Centered>
    )
  }
  return <AppShell onLogout={() => void onLogout()} loggingOut={loggingOut} version={version} />
}

export default function App() {
  const navigate = useNavigate()
  return (
    <RouterProvider navigate={(to) => navigate(to)} useHref={useHref}>
      <Suspense
        fallback={
          <Centered>
            <Spinner />
          </Centered>
        }
      >
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route element={<Protected />}>
            <Route index element={<Overview />} />
            <Route path="nodes" element={<Nodes />} />
            <Route path="nodes/:id" element={<NodeDetail />} />
            <Route path="inbounds" element={<Inbounds />} />
            <Route path="frp" element={<FRP />} />
            <Route path="subscriptions" element={<Subscriptions />} />
            <Route path="users" element={<Users />} />
            <Route path="chains" element={<Chains />} />
            <Route path="routes" element={<RoutePlans />} />
            <Route path="certificates" element={<Certificates />} />
            <Route path="settings" element={<Settings />} />
          </Route>
          {/* Old paths */}
          <Route path="route-plans" element={<Navigate to="/routes" replace />} />
          <Route path="pki" element={<Navigate to="/certificates" replace />} />
          <Route path="dns-certificates" element={<Navigate to="/certificates" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      <ConfirmHost />
      <Toast.Provider placement="bottom end" />
    </RouterProvider>
  )
}
