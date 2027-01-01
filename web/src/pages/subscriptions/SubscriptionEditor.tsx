import { useMemo, type Dispatch, type SetStateAction } from 'react'
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Chip,
  Description,
  Input,
  Label,
  Link,
  ListBox,
  Modal,
  Select,
  Switch,
  Tag,
  TagGroup,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from '@heroui/react'
import { ClockArrowRotateLeft } from '@gravity-ui/icons'
import type { ExternalSource, NodeInboundOption, ProxyChain, ProxyUser, RoutePlan } from '../../api/client'
import { keepsLegacySelection, nodeInboundKey, type LocalMode, type SubscriptionEditorState } from './types'

type Props = {
  editor: SubscriptionEditorState
  setEditor: Dispatch<SetStateAction<SubscriptionEditorState>>
  error: string
  saving: boolean
  options: NodeInboundOption[]
  chains: ProxyChain[]
  sources: ExternalSource[]
  routePlans: RoutePlan[]
  users: ProxyUser[]
  onClose: () => void
  onSave: () => void
}

const LOCAL_MODES: { id: LocalMode; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'custom', label: '指定' },
  { id: 'none', label: '不包含' },
]

const NONE = '__none__'

function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  )
}

export function SubscriptionEditor({
  editor,
  setEditor,
  error,
  saving,
  options,
  chains,
  sources,
  routePlans,
  users,
  onClose,
  onSave,
}: Props) {
  const groups = useMemo(() => {
    const map = new Map<string, { nodeId: string; nodeName: string; status: string; items: NodeInboundOption[] }>()
    for (const item of options) {
      let group = map.get(item.node_id)
      if (!group) {
        group = { nodeId: item.node_id, nodeName: item.node_name, status: item.node_status, items: [] }
        map.set(item.node_id, group)
      }
      group.items.push(item)
    }
    return Array.from(map.values())
  }, [options])

  const protocols = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const item of options) {
      if (!item.protocol) continue
      const keys = map.get(item.protocol) ?? []
      keys.push(nodeInboundKey(item.node_id, item.inbound_id))
      map.set(item.protocol, keys)
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b))
  }, [options])

  const patch = (partial: Partial<SubscriptionEditorState>) => setEditor((current) => ({ ...current, ...partial }))

  const allSelected = (keys: string[]) => keys.length > 0 && keys.every((key) => editor.nodeInboundKeys.has(key))
  const someSelected = (keys: string[]) => keys.some((key) => editor.nodeInboundKeys.has(key))

  function setMany(keys: string[], on: boolean) {
    setEditor((current) => {
      const next = new Set(current.nodeInboundKeys)
      for (const key of keys) {
        if (on) next.add(key)
        else next.delete(key)
      }
      return { ...current, nodeInboundKeys: next }
    })
  }

  /** Replace the selection of one node while leaving other nodes untouched. */
  function setNodeSelection(nodeKeys: string[], selected: Set<string>) {
    setEditor((current) => {
      const next = new Set(current.nodeInboundKeys)
      for (const key of nodeKeys) {
        if (selected.has(key)) next.add(key)
        else next.delete(key)
      }
      return { ...current, nodeInboundKeys: next }
    })
  }

  // Plans are attached from the route plan page by picking this subscription.
  const ownedPlans = editor.id
    ? routePlans.filter((plan) => plan.scope === 'subscription' && plan.subscription_id === editor.id)
    : []
  const legacy = editor.legacyInboundIds.length > 0 && keepsLegacySelection(editor)

  return (
    <Modal.Backdrop isOpen={editor.open} onOpenChange={(open) => !open && onClose()} isDismissable={!saving}>
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{editor.id ? '编辑订阅' : '新建订阅'}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-6">
            {error && (
              <Alert status="danger">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description>{error}</Alert.Description>
                </Alert.Content>
              </Alert>
            )}

            <div className="flex items-end gap-4">
              <TextField className="flex-1" value={editor.name} onChange={(name) => patch({ name })} autoFocus isRequired>
                <Label>名称</Label>
                <Input placeholder="例如：手机" />
              </TextField>
              <Switch isSelected={editor.enabled} onChange={(enabled) => patch({ enabled })} className="pb-2">
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                  分发
                </Switch.Content>
              </Switch>
            </div>

            <Section
              title="本地节点"
              aside={
                editor.localMode === 'custom' && (
                  <Chip size="sm" variant="soft">
                    已选 {editor.nodeInboundKeys.size}
                  </Chip>
                )
              }
            >
              <ToggleButtonGroup
                aria-label="本地节点"
                selectionMode="single"
                disallowEmptySelection
                selectedKeys={[editor.localMode]}
                onSelectionChange={(keys) => {
                  const [next] = Array.from(keys)
                  if (next) patch({ localMode: next as LocalMode })
                }}
              >
                {LOCAL_MODES.map((mode, i) => (
                  <ToggleButton key={mode.id} id={mode.id}>
                    {i > 0 && <ToggleButtonGroup.Separator />}
                    {mode.label}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>

              {editor.localMode === 'custom' && (
                <div className="flex flex-col gap-3">
                  {legacy && (
                    <Chip color="warning" variant="soft" size="sm" className="self-start">
                      <ClockArrowRotateLeft className="size-3.5" />
                      旧版按入站选择：不改动勾选即保持「所有节点生效」
                    </Chip>
                  )}

                  {protocols.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 text-xs text-muted">按协议</span>
                      {protocols.map(([protocol, keys]) => (
                        <ToggleButton
                          key={protocol}
                          size="sm"
                          isSelected={allSelected(keys)}
                          onChange={(on) => setMany(keys, on)}
                          className="font-mono"
                        >
                          {protocol}
                          <span className="text-muted">{keys.length}</span>
                        </ToggleButton>
                      ))}
                    </div>
                  )}

                  {groups.length === 0 ? (
                    <p className="py-4 text-center text-sm text-muted">还没有节点关联入站</p>
                  ) : (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {groups.map((group) => {
                        const keys = group.items.map((item) => nodeInboundKey(item.node_id, item.inbound_id))
                        const all = allSelected(keys)
                        const some = someSelected(keys)
                        return (
                          <Card key={group.nodeId} variant="secondary">
                            <Card.Header>
                              <Checkbox
                                isSelected={all}
                                isIndeterminate={some && !all}
                                onChange={(on) => setMany(keys, on)}
                              >
                                <Checkbox.Content>
                                  <Checkbox.Control>
                                    <Checkbox.Indicator />
                                  </Checkbox.Control>
                                  <span className="flex min-w-0 items-center gap-1.5">
                                    <span
                                      aria-hidden
                                      className={`size-1.5 shrink-0 rounded-full bg-current ${group.status === 'online' ? 'text-success' : 'text-muted'}`}
                                    />
                                    <span className="truncate font-medium">{group.nodeName}</span>
                                  </span>
                                </Checkbox.Content>
                              </Checkbox>
                            </Card.Header>
                            <Card.Content>
                              <TagGroup
                                aria-label={`${group.nodeName} 的入站`}
                                selectionMode="multiple"
                                size="sm"
                                selectedKeys={keys.filter((key) => editor.nodeInboundKeys.has(key))}
                                onSelectionChange={(selection) =>
                                  setNodeSelection(keys, selection === 'all' ? new Set(keys) : new Set(Array.from(selection, String)))
                                }
                              >
                                <TagGroup.List>
                                  {group.items.map((item) => (
                                    <Tag
                                      key={item.inbound_id}
                                      id={nodeInboundKey(item.node_id, item.inbound_id)}
                                      textValue={item.inbound_name}
                                    >
                                      <span className={item.enabled ? undefined : 'text-muted line-through'}>{item.inbound_name}</span>
                                      <span className="font-mono text-xs text-muted">{item.protocol}</span>
                                    </Tag>
                                  ))}
                                </TagGroup.List>
                              </TagGroup>
                            </Card.Content>
                          </Card>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </Section>

            <Section title="代理链">
              {chains.length === 0 ? (
                <p className="text-sm text-muted">还没有代理链</p>
              ) : (
                <>
                  <Switch isSelected={editor.includeAllChains} onChange={(includeAllChains) => patch({ includeAllChains })}>
                    <Switch.Content>
                      <Switch.Control>
                        <Switch.Thumb />
                      </Switch.Control>
                      全部已启用的链
                    </Switch.Content>
                    <Description>含以后新建的；V2Ray 链接不含代理链</Description>
                  </Switch>
                  {!editor.includeAllChains && (
                    <TagGroup
                      aria-label="代理链"
                      selectionMode="multiple"
                      selectedKeys={editor.chainIds}
                      onSelectionChange={(selection) =>
                        patch({
                          chainIds: selection === 'all' ? new Set(chains.map((c) => c.id)) : new Set(Array.from(selection, String)),
                        })
                      }
                    >
                      <TagGroup.List>
                        {chains.map((chain) => (
                          <Tag key={chain.id} id={chain.id} textValue={chain.name}>
                            <span className={chain.enabled ? undefined : 'text-muted line-through'}>{chain.name}</span>
                            <span className="text-xs text-muted">{chain.hops.length} 跳</span>
                          </Tag>
                        ))}
                      </TagGroup.List>
                    </TagGroup>
                  )}
                </>
              )}
            </Section>

            <Section title="外部源">
              {sources.length === 0 ? (
                <p className="text-sm text-muted">还没有外部源</p>
              ) : (
                <TagGroup
                  aria-label="外部源"
                  selectionMode="multiple"
                  selectedKeys={editor.sourceIds}
                  onSelectionChange={(selection) =>
                    patch({
                      sourceIds: selection === 'all' ? new Set(sources.map((s) => s.id)) : new Set(Array.from(selection, String)),
                    })
                  }
                >
                  <TagGroup.List>
                    {sources.map((src) => (
                      <Tag key={src.id} id={src.id} textValue={src.name}>
                        <span className={src.enabled ? undefined : 'text-muted line-through'}>{src.name}</span>
                        <span className="text-xs text-muted">{src.cached_proxy_count}</span>
                      </Tag>
                    ))}
                  </TagGroup.List>
                </TagGroup>
              )}
            </Section>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label>路由规则</Label>
                <div className="flex min-h-9 flex-wrap items-center gap-1.5">
                  {ownedPlans.map((plan) => (
                    <Chip key={plan.id} size="sm" variant={plan.enabled ? 'soft' : 'tertiary'}>
                      <span className={plan.enabled ? undefined : 'line-through'}>{plan.name}</span>
                    </Chip>
                  ))}
                  <Link href="/routes" className="text-sm">
                    {ownedPlans.length ? '管理' : '在路由规则中添加'}
                  </Link>
                </div>
              </div>

              <Select
                value={editor.userId || NONE}
                onChange={(value) => patch({ userId: value === NONE || value == null ? '' : String(value) })}
              >
                <Label>用户</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    <ListBox.Item id={NONE} textValue="共享凭据">
                      共享凭据
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                    {users.map((user) => (
                      <ListBox.Item key={user.id} id={user.id} textValue={user.name}>
                        {user.name}
                        {!user.enabled && <span className="text-xs text-muted">已停用</span>}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
                <Description>绑定后本地节点改用该用户的凭据</Description>
              </Select>
            </div>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" isDisabled={saving} onPress={onClose}>
              取消
            </Button>
            <Button isPending={saving} onPress={onSave}>
              {editor.id ? '保存' : '创建订阅'}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
