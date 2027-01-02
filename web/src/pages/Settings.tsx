import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Button,
  Card,
  Description,
  FieldError,
  Input,
  InputGroup,
  Label,
  NumberField,
  Skeleton,
  Switch,
  TextArea,
  TextField,
  toast,
} from '@heroui/react'
import { ArrowsRotateRight, Copy, Eye, EyeSlash } from '@gravity-ui/icons'
import { getSettings, putSettings, type PutSettingsInput } from '../api/client'
import { IconAction, LoadError, PageHeader, errorText } from '../components/common'
import { copyText } from '../lib/clipboard'
import { useUnsavedNavigation } from '../lib/useUnsavedNavigation'
import {
  draftFromSettings,
  normalizePublicBase,
  randomToken,
  splitCIDRs,
  sameDraft,
  validateSettings,
  type SettingsDraft,
} from './settings/validation'
import { ApiTokens } from './settings/ApiTokens'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <Card.Header>
        <Card.Title>{title}</Card.Title>
      </Card.Header>
      <Card.Content className="flex flex-col gap-5">{children}</Card.Content>
    </Card>
  )
}

export default function SettingsPage() {
  const navigate = useNavigate()
  const [saved, setSaved] = useState<SettingsDraft | null>(null)
  const [draft, setDraft] = useState<SettingsDraft | null>(null)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [touched, setTouched] = useState(false)
  const loadSeq = useRef(0)

  const dirty = saved !== null && draft !== null && !sameDraft(draft, saved)
  const errors = useMemo(() => (draft ? validateSettings(draft) : {}), [draft])
  const invalid = Object.keys(errors).length > 0
  const show = (key: keyof SettingsDraft) => (touched || draft?.[key] !== saved?.[key] ? errors[key] : undefined)

  const allowNavigation = useUnsavedNavigation({ active: dirty })

  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    setLoadError('')
    try {
      const next = draftFromSettings(await getSettings())
      if (seq !== loadSeq.current) return
      setSaved(next)
      setDraft(next)
      setTouched(false)
    } catch (err) {
      if (seq === loadSeq.current) setLoadError(errorText(err, '设置加载失败'))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const patch = (partial: Partial<SettingsDraft>) => setDraft((current) => (current ? { ...current, ...partial } : current))

  function discard() {
    if (!saved) return
    setDraft(saved)
    setTouched(false)
  }

  async function save() {
    if (!draft || saving) return
    if (invalid) {
      setTouched(true)
      toast.danger('先修正标红的字段')
      return
    }
    const changingPassword = draft.newPassword !== ''
    const body: PutSettingsInput = {
      default_agent_token: draft.token,
      grpc_timeout_sec: draft.timeoutSec,
      max_concurrency: draft.concurrency,
      listen_addr: draft.listenAddr.trim(),
      public_base_url: normalizePublicBase(draft.publicBase),
      trusted_proxy_cidrs: splitCIDRs(draft.trustedProxies).join(','),
      agent_download_source: draft.relayDownloads ? 'panel' : 'github',
    }
    if (changingPassword) body.new_password = draft.newPassword
    setSaving(true)
    try {
      const next = draftFromSettings(await putSettings(body))
      setSaved(next)
      setDraft(next)
      setTouched(false)
      if (changingPassword) {
        // The server revokes every session after a password change.
        toast.success('密码已修改，请重新登录')
        allowNavigation()
        navigate('/login', { replace: true })
        return
      }
      toast.success('设置已保存')
    } catch (err) {
      toast.danger(errorText(err, '保存设置失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-6 pb-20">
      <PageHeader title="设置" />
      <LoadError message={loadError} onRetry={() => void load()} />

      {!draft ? (
        !loadError && (
          <div className="flex max-w-3xl flex-col gap-6">
            <Skeleton className="h-56 rounded-3xl" />
            <Skeleton className="h-44 rounded-3xl" />
          </div>
        )
      ) : (
        <form
          className="flex max-w-3xl flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <Section title="节点连接">
            <TextField value={draft.token} onChange={(token) => patch({ token })} isDisabled={saving}>
              <Label>默认 Agent 令牌</Label>
              <InputGroup>
                <InputGroup.Input
                  type={showToken ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-xs"
                />
                <InputGroup.Suffix className="gap-0.5 pr-1">
                  <IconAction
                    icon={showToken ? EyeSlash : Eye}
                    label={showToken ? '隐藏' : '显示'}
                    onPress={() => setShowToken((v) => !v)}
                  />
                  <IconAction
                    icon={Copy}
                    label="复制"
                    isDisabled={!draft.token}
                    onPress={() =>
                      copyText(draft.token).then(
                        () => toast.success('已复制'),
                        () => toast.danger('复制失败，请手动选择文本'),
                      )
                    }
                  />
                  <IconAction
                    icon={ArrowsRotateRight}
                    label="生成新令牌"
                    onPress={() => {
                      patch({ token: randomToken() })
                      setShowToken(true)
                    }}
                  />
                </InputGroup.Suffix>
              </InputGroup>
              <Description>新接入的节点未指定令牌时使用</Description>
            </TextField>

            <div className="grid gap-5 sm:grid-cols-2">
              <NumberField
                value={draft.timeoutSec}
                onChange={(v) => patch({ timeoutSec: v as number })}
                minValue={1}
                maxValue={600}
                isInvalid={!!show('timeoutSec')}
                isDisabled={saving}
                formatOptions={{ style: 'unit', unit: 'second', unitDisplay: 'short' }}
              >
                <Label>gRPC 超时</Label>
                <NumberField.Group>
                  <NumberField.DecrementButton />
                  <NumberField.Input />
                  <NumberField.IncrementButton />
                </NumberField.Group>
                <FieldError>{show('timeoutSec')}</FieldError>
              </NumberField>
              <NumberField
                value={draft.concurrency}
                onChange={(v) => patch({ concurrency: v as number })}
                minValue={1}
                maxValue={256}
                isInvalid={!!show('concurrency')}
                isDisabled={saving}
              >
                <Label>最大并发任务</Label>
                <NumberField.Group>
                  <NumberField.DecrementButton />
                  <NumberField.Input />
                  <NumberField.IncrementButton />
                </NumberField.Group>
                <FieldError>{show('concurrency')}</FieldError>
              </NumberField>
            </div>
          </Section>

          <Section title="访问地址">
            <TextField
              value={draft.publicBase}
              onChange={(publicBase) => patch({ publicBase })}
              isInvalid={!!show('publicBase')}
              isDisabled={saving}
            >
              <Label>公开地址</Label>
              <Input placeholder={window.location.origin} className="font-mono text-xs" />
              {show('publicBase') ? (
                <FieldError>{show('publicBase')}</FieldError>
              ) : (
                <Description>用于订阅链接和 Agent 安装命令；留空则用当前访问地址</Description>
              )}
            </TextField>
            <TextField value={draft.listenAddr} onChange={(listenAddr) => patch({ listenAddr })} isDisabled={saving}>
              <Label>监听地址</Label>
              <Input placeholder=":8080" className="font-mono text-xs" />
              <Description>重启 Panel 后生效</Description>
            </TextField>
            <TextField
              value={draft.trustedProxies}
              onChange={(trustedProxies) => patch({ trustedProxies })}
              isInvalid={!!show('trustedProxies')}
              isDisabled={saving}
            >
              <Label>可信反向代理</Label>
              <TextArea rows={2} placeholder="127.0.0.1/32" className="font-mono text-xs" />
              {show('trustedProxies') ? (
                <FieldError>{show('trustedProxies')}</FieldError>
              ) : (
                <Description>来自这些网段的 X-Forwarded-Proto 才被采信，每行一个</Description>
              )}
            </TextField>
            <Switch
              isSelected={draft.relayDownloads}
              onChange={(relayDownloads) => patch({ relayDownloads })}
              isDisabled={saving}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
                经 Panel 中转下载 Agent
              </Switch.Content>
              <Description>
                {draft.relayDownloads
                  ? '节点只需能访问 Panel，安装和升级文件由 Panel 从 GitHub 取回并校验'
                  : '节点直接从 GitHub 下载安装脚本和二进制'}
              </Description>
            </Switch>
          </Section>

          <Section title="管理员密码">
            <div className="grid gap-5 sm:grid-cols-2">
              <TextField
                type="password"
                value={draft.newPassword}
                onChange={(newPassword) => patch({ newPassword })}
                isInvalid={!!show('newPassword')}
                isDisabled={saving}
              >
                <Label>新密码</Label>
                <Input autoComplete="new-password" placeholder="留空不修改" />
                <FieldError>{show('newPassword')}</FieldError>
              </TextField>
              <TextField
                type="password"
                value={draft.confirmPassword}
                onChange={(confirmPassword) => patch({ confirmPassword })}
                isInvalid={!!show('confirmPassword')}
                isDisabled={saving || !draft.newPassword}
              >
                <Label>确认新密码</Label>
                <Input autoComplete="new-password" />
                <FieldError>{show('confirmPassword')}</FieldError>
              </TextField>
            </div>
          </Section>

          {dirty && (
            <div className="sticky bottom-4 z-10">
              <Card>
                <Card.Content className="flex-row flex-wrap items-center justify-between gap-3">
                  <span className="text-sm font-medium">
                    有未保存的更改
                    {draft.newPassword && <span className="text-warning"> · 保存后需重新登录</span>}
                  </span>
                  <div className="flex gap-2">
                    <Button variant="tertiary" isDisabled={saving} onPress={discard}>
                      放弃更改
                    </Button>
                    <Button type="submit" isPending={saving}>
                      保存
                    </Button>
                  </div>
                </Card.Content>
              </Card>
            </div>
          )}
        </form>
      )}

      {saved && (
        <div className="flex max-w-3xl flex-col gap-6">
          <ApiTokens baseUrl={normalizePublicBase(saved.publicBase) || window.location.origin} />
        </div>
      )}
    </div>
  )
}
