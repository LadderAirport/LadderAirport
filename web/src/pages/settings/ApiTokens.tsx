import { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Card, Chip, Modal, Skeleton, toast } from '@heroui/react'
import { PlugConnection, Plus, TrashBin } from '@gravity-ui/icons'
import { createAPIToken, listAPITokens, revokeAPIToken, type APIToken } from '../../api/client'
import { CopyField, IconAction, LoadError, errorText, relativeTime } from '../../components/common'
import { confirm } from '../../components/confirm'
import { ModalActions, SelectField, TextInput } from '../../components/form'

const EXPIRY_OPTIONS = [
  { id: '30', label: '30 天' },
  { id: '90', label: '90 天' },
  { id: '365', label: '1 年' },
  { id: '0', label: '不过期' },
]

function tokenState(t: APIToken, now: number): { label: string; tone: 'success' | 'default' | 'danger' } {
  if (t.revoked_at_unix) return { label: '已吊销', tone: 'default' }
  if (t.expires_at_unix && t.expires_at_unix <= now) return { label: '已过期', tone: 'danger' }
  return { label: '有效', tone: 'success' }
}

/** API tokens for the MCP endpoint, shown once on creation. */
export function ApiTokens({ baseUrl }: { baseUrl: string }) {
  const [tokens, setTokens] = useState<APIToken[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<{ name: string; plaintext: string } | null>(null)
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/mcp`

  const load = useCallback(async () => {
    setLoadError('')
    try {
      setTokens(await listAPITokens())
    } catch (err) {
      setLoadError(errorText(err, '加载令牌失败'))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function revoke(t: APIToken) {
    const ok = await confirm({
      title: `吊销令牌「${t.name}」`,
      body: '使用这个令牌的 AI 客户端会立即失去访问权限，且无法恢复。',
      action: '吊销',
      danger: true,
    })
    if (!ok) return
    try {
      await revokeAPIToken(t.id)
      toast.success('已吊销')
      void load()
    } catch (err) {
      toast.danger(errorText(err, '吊销失败'))
    }
  }

  const now = Math.floor(Date.now() / 1000)
  const visible = (tokens ?? []).filter((t) => !t.revoked_at_unix)

  return (
    <Card>
      <Card.Header className="flex-row items-center justify-between gap-3">
        <Card.Title>MCP 接入</Card.Title>
        <Button size="sm" variant="secondary" onPress={() => setCreating(true)}>
          <Plus />
          新建令牌
        </Button>
      </Card.Header>
      <Card.Content className="flex flex-col gap-4">
        <CopyField label="MCP 地址" value={endpoint} />
        <LoadError message={loadError} onRetry={() => void load()} />
        {tokens === null ? (
          !loadError && <Skeleton className="h-16 rounded-xl" />
        ) : visible.length === 0 ? (
          <div className="flex items-center gap-3 py-2 text-sm text-muted">
            <PlugConnection className="size-5 shrink-0" />
            新建一个令牌，让 Claude 等 AI 客户端只读访问机群状态、配置和日志
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-separator">
            {visible.map((t) => {
              const state = tokenState(t, now)
              return (
                <li key={t.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium">{t.name}</span>
                      <Chip size="sm" variant="soft" color={state.tone}>
                        {state.label}
                      </Chip>
                      <Chip size="sm" variant="soft">
                        只读
                      </Chip>
                    </div>
                    <span className="text-xs text-muted">
                      <span className="font-mono">{t.prefix}…</span>
                      {' · '}
                      {t.last_used_at_unix ? `${relativeTime(t.last_used_at_unix)}使用（${t.last_used_ip}）` : '从未使用'}
                      {' · '}
                      {t.expires_at_unix ? `${new Date(t.expires_at_unix * 1000).toLocaleDateString('zh-CN')} 到期` : '不过期'}
                    </span>
                  </div>
                  <IconAction icon={TrashBin} label="吊销" onPress={() => void revoke(t)} />
                </li>
              )
            })}
          </ul>
        )}
      </Card.Content>

      <CreateTokenModal
        isOpen={creating}
        onClose={() => setCreating(false)}
        onCreated={(name, plaintext) => {
          setCreating(false)
          setCreated({ name, plaintext })
          void load()
        }}
      />
      <CreatedTokenModal created={created} endpoint={endpoint} onClose={() => setCreated(null)} />
    </Card>
  )
}

function CreateTokenModal({
  isOpen,
  onClose,
  onCreated,
}: {
  isOpen: boolean
  onClose: () => void
  onCreated: (name: string, plaintext: string) => void
}) {
  const [name, setName] = useState('')
  const [expiry, setExpiry] = useState('90')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (isOpen) {
      setName('')
      setExpiry('90')
      setError('')
    }
  }, [isOpen])

  async function submit() {
    setPending(true)
    setError('')
    try {
      const res = await createAPIToken({ name: name.trim(), expires_in_days: Number(expiry) })
      onCreated(res.token.name, res.plaintext)
    } catch (err) {
      setError(errorText(err, '创建失败'))
    } finally {
      setPending(false)
    }
  }

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && !pending && onClose()}>
      <Modal.Container size="sm">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>新建 MCP 令牌</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <form
              id="create-api-token"
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault()
                void submit()
              }}
            >
              <TextInput
                label="名称"
                value={name}
                onChange={setName}
                placeholder="例如：Claude Code 笔记本"
                isRequired
                autoFocus
                isDisabled={pending}
              />
              <SelectField label="有效期" value={expiry} onChange={setExpiry} options={EXPIRY_OPTIONS} isDisabled={pending} />
              {error && (
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Title>{error}</Alert.Title>
                  </Alert.Content>
                </Alert>
              )}
            </form>
          </Modal.Body>
          <Modal.Footer>
            <ModalActions
              onCancel={onClose}
              submitLabel="创建"
              pending={pending}
              isDisabled={!name.trim()}
              formId="create-api-token"
            />
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function CreatedTokenModal({
  created,
  endpoint,
  onClose,
}: {
  created: { name: string; plaintext: string } | null
  endpoint: string
  onClose: () => void
}) {
  const command = created
    ? `claude mcp add --transport http ladder-airport ${endpoint} --header "Authorization: Bearer ${created.plaintext}"`
    : ''
  return (
    <Modal.Backdrop isOpen={created !== null} onOpenChange={(open) => !open && onClose()} isDismissable={false}>
      <Modal.Container size="md">
        <Modal.Dialog>
          <Modal.Header>
            <Modal.Heading>令牌「{created?.name}」已创建</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <Alert status="warning">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>令牌只显示这一次，关闭后无法再查看</Alert.Title>
              </Alert.Content>
            </Alert>
            {created && (
              <>
                <CopyField label="令牌" value={created.plaintext} />
                <CopyField label="添加到 Claude Code" value={command} />
              </>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button onPress={onClose}>我已保存</Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
