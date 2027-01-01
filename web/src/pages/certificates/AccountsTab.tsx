import { useEffect, useState } from 'react'
import { Button, Card, Checkbox, EmptyState, Modal, Table, toast } from '@heroui/react'
import { Flask, Play, Plus, TrashBin } from '@gravity-ui/icons'
import {
  createACMEAccount,
  createDNSAccount,
  deleteACMEAccount,
  deleteDNSAccount,
  registerACMEAccount,
  testDNSAccount,
  type ACMEAccount,
  type DNSAccount,
  type DNSProviderMetadata,
} from '@/api/client'
import { IconAction, StatusChip, errorText, relativeTime } from '@/components/common'
import { confirm } from '@/components/confirm'
import { acmeState, fullTime } from './labels'
import { Advanced, Cell2, ChoiceField, ErrorLine, ModalActions, RowMenu, SelectField, TextInput } from '@/components/form'

type Props = {
  providers: DNSProviderMetadata[]
  dnsAccounts: DNSAccount[]
  acmeAccounts: ACMEAccount[]
  loaded: boolean
  onChanged: () => void
}

export function AccountsTab({ providers, dnsAccounts, acmeAccounts, loaded, onChanged }: Props) {
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [dnsOpen, setDnsOpen] = useState(false)
  const [acmeOpen, setAcmeOpen] = useState(false)
  const providerLabel = (name: string) => providers.find((p) => p.name === name)?.label ?? name

  async function run(key: string, work: () => Promise<unknown>, ok: string, fail: string) {
    if (busy[key]) return
    setBusy((b) => ({ ...b, [key]: true }))
    try {
      await work()
      toast.success(ok)
    } catch (err) {
      toast.danger(errorText(err, fail))
    } finally {
      setBusy((b) => ({ ...b, [key]: false }))
      onChanged()
    }
  }

  async function removeDNS(a: DNSAccount) {
    const ok = await confirm({ title: `删除 DNS 账号 ${a.name}`, body: '仍有域名使用时无法删除。', action: '删除账号', danger: true })
    if (ok) void run(a.id, () => deleteDNSAccount(a.id), 'DNS 账号已删除', '删除 DNS 账号失败')
  }

  async function removeACME(a: ACMEAccount) {
    const ok = await confirm({ title: `删除 ACME 账号 ${a.name}`, body: '仍有证书使用时无法删除。', action: '删除账号', danger: true })
    if (ok) void run(a.id, () => deleteACMEAccount(a.id), 'ACME 账号已删除', '删除 ACME 账号失败')
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <Card.Header className="flex-row items-center justify-between">
          <Card.Title>DNS 账号</Card.Title>
          <Button size="sm" variant="secondary" onPress={() => setDnsOpen(true)}>
            <Plus />
            添加 DNS 账号
          </Button>
        </Card.Header>
        <Card.Content>
          <Table variant="secondary">
            <Table.ScrollContainer>
              <Table.Content aria-label="DNS 账号" className="min-w-[640px]">
                <Table.Header>
                  <Table.Column isRowHeader>名称</Table.Column>
                  <Table.Column>区域</Table.Column>
                  <Table.Column>连接</Table.Column>
                  <Table.Column className="w-24" aria-label="操作">
                    {''}
                  </Table.Column>
                </Table.Header>
                <Table.Body
                  items={dnsAccounts}
                  renderEmptyState={() => (
                    <EmptyState className="py-6 text-center text-sm text-muted">{loaded ? '还没有 DNS 账号' : '加载中…'}</EmptyState>
                  )}
                >
                  {(a) => (
                    <Table.Row id={a.id}>
                      <Table.Cell>
                        <Cell2 primary={a.name} secondary={providerLabel(a.provider)} />
                      </Table.Cell>
                      <Table.Cell className="font-mono text-sm">
                        {a.zone || <span className="font-sans text-warning">未配置</span>}
                      </Table.Cell>
                      <Table.Cell>
                        {!a.enabled ? (
                          <StatusChip tone="default">已停用</StatusChip>
                        ) : !a.has_credentials ? (
                          <StatusChip tone="warning">缺少凭据</StatusChip>
                        ) : a.last_test_error ? (
                          <StatusChip tone="danger">测试失败</StatusChip>
                        ) : a.last_test_unix ? (
                          <StatusChip tone="success">正常</StatusChip>
                        ) : (
                          <StatusChip tone="default">未测试</StatusChip>
                        )}
                        {a.last_test_unix > 0 && (
                          <span className="ml-2 text-xs text-muted" title={fullTime(a.last_test_unix)}>
                            {relativeTime(a.last_test_unix)}
                          </span>
                        )}
                        <ErrorLine text={a.last_test_error} />
                      </Table.Cell>
                      <Table.Cell>
                        <div className="flex justify-end gap-1">
                          <IconAction
                            icon={Flask}
                            label="测试连接"
                            isPending={busy[`test-${a.id}`]}
                            onPress={() => void run(`test-${a.id}`, () => testDNSAccount(a.id), 'DNS 连接正常', 'DNS 连接测试失败')}
                          />
                          <RowMenu items={[{ id: 'delete', label: '删除账号', icon: TrashBin, danger: true }]} onAction={() => void removeDNS(a)} />
                        </div>
                      </Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        </Card.Content>
      </Card>

      <Card>
        <Card.Header className="flex-row items-center justify-between">
          <Card.Title>ACME 账号</Card.Title>
          <Button size="sm" variant="secondary" onPress={() => setAcmeOpen(true)}>
            <Plus />
            添加 ACME 账号
          </Button>
        </Card.Header>
        <Card.Content>
          <Table variant="secondary">
            <Table.ScrollContainer>
              <Table.Content aria-label="ACME 账号" className="min-w-[640px]">
                <Table.Header>
                  <Table.Column isRowHeader>名称</Table.Column>
                  <Table.Column>CA</Table.Column>
                  <Table.Column>状态</Table.Column>
                  <Table.Column className="w-24" aria-label="操作">
                    {''}
                  </Table.Column>
                </Table.Header>
                <Table.Body
                  items={acmeAccounts}
                  renderEmptyState={() => (
                    <EmptyState className="py-6 text-center text-sm text-muted">{loaded ? '还没有 ACME 账号' : '加载中…'}</EmptyState>
                  )}
                >
                  {(a) => {
                    const st = acmeState(a.status)
                    return (
                      <Table.Row id={a.id}>
                        <Table.Cell>
                          <Cell2 primary={a.name} secondary={a.email} />
                        </Table.Cell>
                        <Table.Cell>
                          <Cell2 primary={caLabel(a.directory_url)} secondary={a.directory_url} />
                        </Table.Cell>
                        <Table.Cell>
                          <StatusChip tone={st.tone}>{st.text}</StatusChip>
                          <ErrorLine text={a.last_error} />
                        </Table.Cell>
                        <Table.Cell>
                          <div className="flex justify-end gap-1">
                            {a.status !== 'active' && (
                              <IconAction
                                icon={Play}
                                label="注册账号"
                                isPending={busy[`reg-${a.id}`]}
                                onPress={() => void run(`reg-${a.id}`, () => registerACMEAccount(a.id), 'ACME 账号已注册', '注册 ACME 账号失败')}
                              />
                            )}
                            <RowMenu items={[{ id: 'delete', label: '删除账号', icon: TrashBin, danger: true }]} onAction={() => void removeACME(a)} />
                          </div>
                        </Table.Cell>
                      </Table.Row>
                    )
                  }}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        </Card.Content>
      </Card>

      <CreateDNSModal isOpen={dnsOpen} onClose={() => setDnsOpen(false)} providers={providers} onCreated={onChanged} />
      <CreateACMEModal isOpen={acmeOpen} onClose={() => setAcmeOpen(false)} onCreated={onChanged} />
    </div>
  )
}

const LE_PROD = 'https://acme-v02.api.letsencrypt.org/directory'
const LE_STAGING = 'https://acme-staging-v02.api.letsencrypt.org/directory'

function caLabel(url: string): string {
  if (url === LE_PROD) return "Let's Encrypt"
  if (url === LE_STAGING) return "Let's Encrypt 测试"
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function CreateDNSModal({
  isOpen,
  onClose,
  providers,
  onCreated,
}: {
  isOpen: boolean
  onClose: () => void
  providers: DNSProviderMetadata[]
  onCreated: () => void
}) {
  const [name, setName] = useState('')
  const [provider, setProvider] = useState('')
  const [zone, setZone] = useState('')
  const [creds, setCreds] = useState<Record<string, string>>({})
  const [showErrors, setShowErrors] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    setName('')
    setProvider(providers[0]?.name ?? '')
    setZone('')
    setCreds({})
    setShowErrors(false)
    // Reset only when the modal opens.
  }, [isOpen])

  const meta = providers.find((p) => p.name === provider)
  const fields = meta?.credential_fields ?? []
  const missing = (k: string) => showErrors && fields.some((f) => f.name === k && f.required) && !creds[k]?.trim()
  const invalid = !provider || !zone.trim() || fields.some((f) => f.required && !creds[f.name]?.trim())

  async function submit() {
    if (invalid) {
      setShowErrors(true)
      return
    }
    setSaving(true)
    try {
      const credentials = Object.fromEntries(Object.entries(creds).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v))
      const created = await createDNSAccount({ name: name.trim() || zone.trim(), provider, zone: zone.trim(), credentials, settings: {} })
      onClose()
      onCreated()
      try {
        await testDNSAccount(created.id)
        toast.success('DNS 账号已添加，连接正常')
      } catch (err) {
        toast.danger(errorText(err, 'DNS 账号已添加，但连接测试失败'))
      }
      onCreated()
    } catch (e) {
      toast.danger(errorText(e, '添加 DNS 账号失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && !saving && onClose()}>
      <Modal.Container size="md">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>添加 DNS 账号</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField
                label="服务商"
                value={provider}
                onChange={(v) => {
                  setProvider(v)
                  setCreds({})
                }}
                options={providers.map((p) => ({ id: p.name, label: p.label }))}
              />
              <TextInput label="名称" value={name} onChange={setName} placeholder={zone.trim() || 'example.com'} />
            </div>
            <TextInput
              label="区域（Zone）"
              value={zone}
              onChange={setZone}
              placeholder="example.com"
              mono
              description="一个账号只管理一个区域"
              error={showErrors && !zone.trim() ? '填写区域' : ''}
            />
            {fields.filter((f) => f.required).map((f) => (
              <TextInput
                key={`${provider}-${f.name}`}
                label={f.label}
                value={creds[f.name] ?? ''}
                onChange={(v) => setCreds((c) => ({ ...c, [f.name]: v }))}
                type={f.secret ? 'password' : 'text'}
                mono
                description={f.description}
                error={missing(f.name) ? `填写 ${f.label}` : ''}
              />
            ))}
            {fields.some((f) => !f.required) && (
              <Advanced title="可选凭据">
                {fields
                  .filter((f) => !f.required)
                  .map((f) => (
                    <TextInput
                      key={`${provider}-${f.name}`}
                      label={f.label}
                      value={creds[f.name] ?? ''}
                      onChange={(v) => setCreds((c) => ({ ...c, [f.name]: v }))}
                      type={f.secret ? 'password' : 'text'}
                      mono
                      description={f.description}
                    />
                  ))}
              </Advanced>
            )}
          </Modal.Body>
          <Modal.Footer>
            <ModalActions onCancel={onClose} submitLabel="添加账号" pending={saving} onSubmit={() => void submit()} />
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function CreateACMEModal({ isOpen, onClose, onCreated }: { isOpen: boolean; onClose: () => void; onCreated: () => void }) {
  const [preset, setPreset] = useState<'staging' | 'prod' | 'custom'>('staging')
  const [name, setName] = useState('')
  const [url, setUrl] = useState(LE_STAGING)
  const [email, setEmail] = useState('')
  const [eabKeyId, setEabKeyId] = useState('')
  const [eabHmac, setEabHmac] = useState('')
  const [terms, setTerms] = useState(false)
  const [showErrors, setShowErrors] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    setPreset('staging')
    setName('')
    setUrl(LE_STAGING)
    setEmail('')
    setEabKeyId('')
    setEabHmac('')
    setTerms(false)
    setShowErrors(false)
  }, [isOpen])

  function choose(p: string) {
    const next = p as typeof preset
    setPreset(next)
    if (next === 'staging') setUrl(LE_STAGING)
    else if (next === 'prod') setUrl(LE_PROD)
    else setUrl('')
  }

  const defaultName = preset === 'prod' ? "Let's Encrypt" : preset === 'staging' ? "Let's Encrypt 测试" : ''
  const finalName = name.trim() || defaultName
  const invalid = !finalName || !url.trim() || !terms || (Boolean(eabKeyId.trim()) !== Boolean(eabHmac.trim()))

  async function submit() {
    if (invalid) {
      setShowErrors(true)
      return
    }
    setSaving(true)
    try {
      const account = await createACMEAccount({
        name: finalName,
        directory_url: url.trim(),
        email: email.trim() || undefined,
        eab_key_id: eabKeyId.trim() || undefined,
        eab_hmac: eabHmac.trim() || undefined,
        accept_terms: true,
      })
      onClose()
      try {
        await registerACMEAccount(account.id)
        toast.success('ACME 账号已注册')
      } catch (err) {
        toast.danger(errorText(err, 'ACME 账号已保存，但注册失败'))
      }
      onCreated()
    } catch (e) {
      toast.danger(errorText(e, '添加 ACME 账号失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && !saving && onClose()}>
      <Modal.Container size="md">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>添加 ACME 账号</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <ChoiceField
              label="CA"
              value={preset}
              onChange={choose}
              options={[
                { id: 'staging', label: "Let's Encrypt 测试" },
                { id: 'prod', label: "Let's Encrypt" },
                { id: 'custom', label: '自定义' },
              ]}
            />
            {preset === 'custom' && (
              <TextInput
                label="Directory URL"
                value={url}
                onChange={setUrl}
                type="url"
                mono
                placeholder="https://acme.example.com/directory"
                error={showErrors && !url.trim() ? '填写 Directory URL' : ''}
              />
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <TextInput
                label="名称"
                value={name}
                onChange={setName}
                placeholder={defaultName || 'zerossl'}
                error={showErrors && !finalName ? '填写名称' : ''}
              />
              <TextInput label="邮箱" value={email} onChange={setEmail} type="email" placeholder="ops@example.com" />
            </div>
            <Advanced title="EAB（ZeroSSL 等需要）">
              <TextInput label="EAB Key ID" value={eabKeyId} onChange={setEabKeyId} mono />
              <TextInput
                label="EAB HMAC"
                value={eabHmac}
                onChange={setEabHmac}
                type="password"
                mono
                error={showErrors && Boolean(eabKeyId.trim()) !== Boolean(eabHmac.trim()) ? 'Key ID 和 HMAC 需同时填写' : ''}
              />
            </Advanced>
            <Checkbox isSelected={terms} onChange={setTerms} isInvalid={showErrors && !terms}>
              <Checkbox.Content>
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                接受该 CA 的服务条款
              </Checkbox.Content>
            </Checkbox>
          </Modal.Body>
          <Modal.Footer>
            <ModalActions onCancel={onClose} submitLabel="添加并注册" pending={saving} onSubmit={() => void submit()} />
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
