import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Button, Card, FieldError, Form, Input, Label, TextField, useTheme } from '@heroui/react'
import { ApiError, listNodes, login } from '../api/client'

export default function Login() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const next = safeNextPath(params.get('next'))
  const { resolvedTheme } = useTheme('system')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    document.title = '登录 · Ladder Airport'
    let cancelled = false
    listNodes()
      .then(() => !cancelled && navigate(next, { replace: true }))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [navigate, next])

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    if (!password) {
      setError('输入管理员密码')
      return
    }
    setBusy(true)
    setError('')
    try {
      await login(password)
      navigate(next, { replace: true })
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? '密码不对'
          : err instanceof Error && err.message
            ? err.message
            : '登录失败',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6">
      <Card className="w-full max-w-sm">
        <Card.Header className="items-center gap-3 pt-2 text-center">
          <img src={resolvedTheme === 'dark' ? '/logo-dark.png' : '/logo-light.png'} alt="" className="size-12" />
          <Card.Title className="text-xl">Ladder Airport</Card.Title>
        </Card.Header>
        <Card.Content>
          <Form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
            <TextField
              fullWidth
              name="password"
              type="password"
              value={password}
              onChange={(value) => {
                setPassword(value)
                setError('')
              }}
              isInvalid={!!error}
              autoFocus
              autoComplete="current-password"
            >
              <Label>管理员密码</Label>
              <Input />
              <FieldError>{error}</FieldError>
            </TextField>
            <Button type="submit" fullWidth isPending={busy}>
              登录
            </Button>
          </Form>
        </Card.Content>
      </Card>
    </main>
  )
}

function safeNextPath(requested: string | null): string {
  if (requested && requested.startsWith('/') && !requested.startsWith('//') && !requested.includes('\\') && !requested.startsWith('/login')) {
    return requested
  }
  return '/'
}
