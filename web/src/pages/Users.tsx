import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Chip, Dropdown, EmptyState, Label, Link, Switch, Table, Tabs, Tooltip, toast } from '@heroui/react'
import { ArrowsRotateRight, Ellipsis, Key, Pencil, Persons, Plus, Server, TrashBin, TriangleExclamation } from '@gravity-ui/icons'
import {
  createProxyUser,
  deleteProxyUser,
  listNodeAdmissions,
  listNodes,
  listProxyUsers,
  resetProxyUserCredentials,
  setNodeAdmission,
  updateProxyUser,
  type Node,
  type NodeAdmission,
  type ProxyUser,
} from '../api/client'
import { IconAction, LoadError, PageHeader, StatusChip, errorText } from '../components/common'
import { confirm } from '../components/confirm'
import { statusLabel } from '../lib/nodeDisplay'
import { nodeTone } from '../lib/status'
import { CLOSED_USER, UserEditor, type UserDraft } from './users/UserEditor'

type Tab = 'users' | 'admission'

/** Node config is re-pushed ~5s after any of these changes. */
const PUSHED = '约 5 秒后下发到节点'

export default function UsersPage() {
  const [tab, setTab] = useState<Tab>('users')
  const [users, setUsers] = useState<ProxyUser[]>([])
  const [nodes, setNodes] = useState<Node[]>([])
  const [admissions, setAdmissions] = useState<NodeAdmission[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [draft, setDraft] = useState<UserDraft>(CLOSED_USER)
  const [draftError, setDraftError] = useState('')
  const [saving, setSaving] = useState(false)

  const admissionByNode = useMemo(() => new Map(admissions.map((a) => [a.node_id, a])), [admissions])

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const [u, n, a] = await Promise.all([listProxyUsers(), listNodes(), listNodeAdmissions()])
      setUsers(u ?? [])
      setNodes(n ?? [])
      setAdmissions(a ?? [])
      setLoaded(true)
    } catch (err) {
      setLoadError(errorText(err, '用户加载失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  function mark(key: string, on: boolean) {
    setPending((current) => {
      const next = new Set(current)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })
  }

  const replaceUser = (updated: ProxyUser) =>
    setUsers((current) => current.map((item) => (item.id === updated.id ? updated : item)))

  async function save() {
    if (saving) return
    const name = draft.name.trim()
    if (!name) {
      setDraftError('请填写用户名')
      return
    }
    setSaving(true)
    setDraftError('')
    try {
      const body = { name, note: draft.note.trim(), enabled: draft.enabled }
      if (draft.id) {
        replaceUser(await updateProxyUser(draft.id, body))
        toast.success('用户已保存')
      } else {
        const created = await createProxyUser(body)
        setUsers((current) => [...current, created])
        toast.success('用户已创建', { description: '在订阅里绑定该用户即可分发独立凭据' })
      }
      setDraft(CLOSED_USER)
    } catch (err) {
      setDraftError(errorText(err, '保存用户失败'))
    } finally {
      setSaving(false)
    }
  }

  async function toggleUser(user: ProxyUser, enabled: boolean) {
    mark(user.id, true)
    try {
      replaceUser(await updateProxyUser(user.id, { enabled }))
      toast.success(enabled ? '用户已启用' : '用户已停用，订阅链接随即失效', { description: PUSHED })
    } catch (err) {
      toast.danger(errorText(err, enabled ? '启用用户失败' : '停用用户失败'))
    } finally {
      mark(user.id, false)
    }
  }

  async function resetCredentials(user: ProxyUser) {
    const ok = await confirm({
      title: `重置「${user.name}」的凭据？`,
      body: '所有 UUID / 密码都会更换，旧客户端配置立即失效，需要刷新订阅。',
      action: '重置凭据',
      danger: true,
    })
    if (!ok) return
    mark(user.id, true)
    try {
      replaceUser(await resetProxyUserCredentials(user.id))
      toast.success('凭据已重置', { description: `客户端需刷新订阅；${PUSHED}` })
    } catch (err) {
      toast.danger(errorText(err, '重置凭据失败'))
    } finally {
      mark(user.id, false)
    }
  }

  async function removeUser(user: ProxyUser) {
    const ok = await confirm({
      title: `删除用户「${user.name}」？`,
      body: user.subscription_count > 0 ? `${user.subscription_count} 个订阅会解除绑定，改用共享凭据。` : undefined,
      action: '删除用户',
      danger: true,
    })
    if (!ok) return
    mark(user.id, true)
    try {
      await deleteProxyUser(user.id)
      setUsers((current) => current.filter((item) => item.id !== user.id))
      toast.success('用户已删除')
    } catch (err) {
      toast.danger(errorText(err, '删除用户失败'))
    } finally {
      mark(user.id, false)
    }
  }

  async function toggleAdmission(node: Node, admissionOnly: boolean) {
    if (
      admissionOnly &&
      !(await confirm({
        title: `${node.name} 仅准入用户？`,
        body: '该节点入站的共享凭据失效，未绑定用户的订阅不再包含这些入站。SS2022 会切换为多用户模式。',
        action: '开启',
      }))
    )
      return
    const key = `node:${node.id}`
    mark(key, true)
    try {
      const updated = await setNodeAdmission(node.id, admissionOnly)
      setAdmissions((current) => [...current.filter((item) => item.node_id !== updated.node_id), updated])
      toast.success(admissionOnly ? '已开启仅准入用户' : '已恢复共享凭据', { description: PUSHED })
    } catch (err) {
      toast.danger(errorText(err, '切换节点准入失败'))
    } finally {
      mark(key, false)
    }
  }

  const openEdit = (user: ProxyUser) => {
    setDraftError('')
    setDraft({ open: true, id: user.id, name: user.name, note: user.note, enabled: user.enabled })
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="用户"
        actions={
          <>
            <IconAction
              icon={ArrowsRotateRight}
              label="重新加载"
              variant="secondary"
              size="md"
              isPending={loading}
              onPress={() => void load()}
            />
            <Button
              onPress={() => {
                setDraftError('')
                setDraft({ ...CLOSED_USER, open: true })
              }}
            >
              <Plus />
              新建用户
            </Button>
          </>
        }
      />
      <LoadError message={loadError} onRetry={() => void load()} />

      <Tabs selectedKey={tab} onSelectionChange={(key) => setTab(key as Tab)}>
        <Tabs.ListContainer>
          <Tabs.List aria-label="用户分区">
            <Tabs.Tab id="users">
              用户
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="admission">
              节点准入
              <Tabs.Indicator />
            </Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>

        <Tabs.Panel id="users" className="pt-5">
          <Table>
            <Table.ScrollContainer>
              <Table.Content aria-label="用户" className="min-w-[640px]">
                <Table.Header>
                  <Table.Column isRowHeader>用户</Table.Column>
                  <Table.Column>订阅</Table.Column>
                  <Table.Column>启用</Table.Column>
                  <Table.Column className="w-24 text-right">操作</Table.Column>
                </Table.Header>
                <Table.Body
                  items={users}
                  dependencies={[pending]}
                  renderEmptyState={() => (
                    <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                      <Persons className="size-6 text-muted" />
                      <span className="text-sm text-muted">{loaded ? '还没有用户' : '加载中…'}</span>
                      {loaded && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onPress={() => {
                            setDraftError('')
                            setDraft({ ...CLOSED_USER, open: true })
                          }}
                        >
                          <Plus />
                          新建用户
                        </Button>
                      )}
                    </EmptyState>
                  )}
                >
                  {(user) => {
                    const busy = pending.has(user.id)
                    return (
                      <Table.Row id={user.id}>
                        <Table.Cell>
                          <div className={`font-medium ${user.enabled ? '' : 'text-muted'}`}>{user.name}</div>
                          {user.note && <div className="max-w-md truncate text-xs text-muted">{user.note}</div>}
                        </Table.Cell>
                        <Table.Cell>
                          {user.subscription_count > 0 ? (
                            <Link href="/subscriptions" className="text-sm">
                              {user.subscription_count} 个
                            </Link>
                          ) : (
                            <span className="text-sm text-muted">未绑定</span>
                          )}
                        </Table.Cell>
                        <Table.Cell>
                          <Switch
                            aria-label={user.enabled ? '停用用户' : '启用用户'}
                            isSelected={user.enabled}
                            isDisabled={busy}
                            onChange={(on) => void toggleUser(user, on)}
                          >
                            <Switch.Content>
                              <Switch.Control>
                                <Switch.Thumb />
                              </Switch.Control>
                            </Switch.Content>
                          </Switch>
                        </Table.Cell>
                        <Table.Cell>
                          <div className="flex justify-end gap-1">
                            <IconAction icon={Pencil} label="编辑" isDisabled={busy} onPress={() => openEdit(user)} />
                            <Dropdown>
                              <Button isIconOnly size="sm" variant="ghost" aria-label="更多" isDisabled={busy}>
                                <Ellipsis />
                              </Button>
                              <Dropdown.Popover placement="bottom end">
                                <Dropdown.Menu
                                  onAction={(key) => (key === 'reset' ? void resetCredentials(user) : void removeUser(user))}
                                >
                                  <Dropdown.Item id="reset" textValue="重置凭据">
                                    <Key className="size-4 text-muted" />
                                    <Label>重置凭据</Label>
                                  </Dropdown.Item>
                                  <Dropdown.Item id="delete" textValue="删除用户" variant="danger">
                                    <TrashBin className="size-4 text-danger" />
                                    <Label>删除用户</Label>
                                  </Dropdown.Item>
                                </Dropdown.Menu>
                              </Dropdown.Popover>
                            </Dropdown>
                          </div>
                        </Table.Cell>
                      </Table.Row>
                    )
                  }}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        </Tabs.Panel>

        <Tabs.Panel id="admission" className="pt-5">
          <Table>
            <Table.ScrollContainer>
              <Table.Content aria-label="节点准入" className="min-w-[640px]">
                <Table.Header>
                  <Table.Column isRowHeader>节点</Table.Column>
                  <Table.Column>状态</Table.Column>
                  <Table.Column>仍用共享凭据的入站</Table.Column>
                  <Table.Column className="w-32">仅准入用户</Table.Column>
                </Table.Header>
                <Table.Body
                  items={nodes}
                  dependencies={[pending, admissionByNode]}
                  renderEmptyState={() => (
                    <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                      <Server className="size-6 text-muted" />
                      <span className="text-sm text-muted">{loaded ? '还没有节点' : '加载中…'}</span>
                    </EmptyState>
                  )}
                >
                  {(node) => {
                    const admission = admissionByNode.get(node.id)
                    const only = admission?.admission_only ?? false
                    const shared = admission?.shared_inbounds ?? []
                    return (
                      <Table.Row id={node.id}>
                        <Table.Cell>
                          <Link href={`/nodes/${node.id}`} className="font-medium">
                            {node.name}
                          </Link>
                        </Table.Cell>
                        <Table.Cell>
                          <StatusChip tone={nodeTone(node.status)}>{statusLabel(node.status)}</StatusChip>
                        </Table.Cell>
                        <Table.Cell>
                          {shared.length === 0 ? (
                            <span className="text-sm text-muted">—</span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {shared.map((inbound) => (
                                <Tooltip key={inbound.id}>
                                  <Tooltip.Trigger aria-label={`${inbound.name}：${inbound.reason}`}>
                                    <Chip size="sm" variant="soft" color={only ? 'warning' : 'default'}>
                                      {only && <TriangleExclamation className="size-3" />}
                                      {inbound.name}
                                      <span className="font-mono">{inbound.protocol}</span>
                                    </Chip>
                                  </Tooltip.Trigger>
                                  <Tooltip.Content>{inbound.reason}</Tooltip.Content>
                                </Tooltip>
                              ))}
                            </div>
                          )}
                        </Table.Cell>
                        <Table.Cell>
                          <Switch
                            aria-label={`${node.name} 仅准入用户`}
                            isSelected={only}
                            isDisabled={pending.has(`node:${node.id}`)}
                            onChange={(on) => void toggleAdmission(node, on)}
                          >
                            <Switch.Content>
                              <Switch.Control>
                                <Switch.Thumb />
                              </Switch.Control>
                            </Switch.Content>
                          </Switch>
                        </Table.Cell>
                      </Table.Row>
                    )
                  }}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        </Tabs.Panel>
      </Tabs>

      <UserEditor
        draft={draft}
        onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
        error={draftError}
        saving={saving}
        onClose={() => !saving && setDraft(CLOSED_USER)}
        onSave={() => void save()}
      />
    </div>
  )
}
