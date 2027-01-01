import { useEffect, useMemo, useState } from 'react'
import { AlertDialog, Button, Chip, EmptyState, FieldError, InputGroup, Label, Modal, Table, TextField, Tooltip, toast } from '@heroui/react'
import { ArrowsRotateRight, Globe, TrashBin, TriangleExclamation } from '@gravity-ui/icons'
import {
  createManagedDomain,
  deleteManagedDomain,
  reconcileManagedDomain,
  type DNSAccount,
  type ManagedDomain,
  type Node,
} from '@/api/client'
import { IconAction, StatusChip, errorText, relativeTime } from '@/components/common'
import { confirm } from '@/components/confirm'
import { ADDRESS_SOURCES, RECORD_MODES, domainState, fullTime, hasPanelRecords } from './labels'
import { Advanced, Cell2, ChoiceField, ErrorLine, ModalActions, NumberInput, RowMenu, SelectField, TextInput } from '@/components/form'

type Props = {
  domains: ManagedDomain[]
  accounts: DNSAccount[]
  nodes: Node[]
  loaded: boolean
  creating: boolean
  onCreatingChange: (open: boolean) => void
  onChanged: () => void
}

export function DomainsTab({ domains, accounts, nodes, loaded, creating, onCreatingChange, onChanged }: Props) {
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [deleting, setDeleting] = useState<ManagedDomain | null>(null)
  const nodeName = useMemo(() => new Map(nodes.map((n) => [n.id, n.name])), [nodes])

  async function run(id: string, work: () => Promise<unknown>, ok: string, fail: string) {
    if (busy[id]) return
    setBusy((b) => ({ ...b, [id]: true }))
    try {
      await work()
      toast.success(ok)
      onChanged()
    } catch (err) {
      toast.danger(errorText(err, fail))
    } finally {
      setBusy((b) => ({ ...b, [id]: false }))
    }
  }

  async function requestDelete(domain: ManagedDomain) {
    if (hasPanelRecords(domain)) {
      setDeleting(domain)
      return
    }
    const stuck = domain.state === 'deleting'
    const ok = await confirm({
      title: `删除 ${domain.fqdn}`,
      body: stuck ? '记录清理未完成。继续将只从 Panel 删除，外部 DNS 记录需手动清理。' : '外部 DNS 记录会保留。',
      action: '删除域名',
      danger: true,
    })
    if (ok) void run(domain.id, () => deleteManagedDomain(domain.id, false), '域名已删除', '删除域名失败')
  }

  function finishDelete(domain: ManagedDomain, deleteRecords: boolean) {
    setDeleting(null)
    void run(
      domain.id,
      () => deleteManagedDomain(domain.id, deleteRecords),
      deleteRecords ? '正在清理 DNS 记录，完成后域名自动移除' : '域名已删除，DNS 记录已保留',
      '删除域名失败',
    )
  }

  return (
    <>
      <Table>
        <Table.ScrollContainer>
          <Table.Content aria-label="托管域名" className="min-w-[860px]">
            <Table.Header>
              <Table.Column isRowHeader>域名</Table.Column>
              <Table.Column>记录</Table.Column>
              <Table.Column>解析值</Table.Column>
              <Table.Column>状态</Table.Column>
              <Table.Column>同步</Table.Column>
              <Table.Column className="w-24" aria-label="操作">
                {''}
              </Table.Column>
            </Table.Header>
            <Table.Body
              items={domains}
              renderEmptyState={() => (
                <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                  <Globe className="size-6 text-muted" />
                  <span className="text-sm text-muted">{loaded ? '还没有托管域名' : '加载中…'}</span>
                  {loaded && (
                    <Button size="sm" variant="secondary" isDisabled={accounts.length === 0} onPress={() => onCreatingChange(true)}>
                      {accounts.length === 0 ? '先添加 DNS 账号' : '添加域名'}
                    </Button>
                  )}
                </EmptyState>
              )}
            >
              {(d) => {
                const st = domainState(d.state)
                const desired = [d.desired_ipv4, d.desired_ipv6, d.desired_cname].filter(Boolean) as string[]
                const observed = [...(d.observed_ipv4 ?? []), ...(d.observed_ipv6 ?? []), ...(d.observed_cname ?? [])]
                const drift = d.state === 'ready' && desired.length > 0 && !sameSet(desired, observed)
                return (
                  <Table.Row id={d.id}>
                    <Table.Cell>
                      <Cell2 primary={d.fqdn} secondary={nodeName.get(d.node_id) ?? d.node_id} />
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-wrap items-center gap-1">
                        <Chip size="sm" variant="soft">
                          {RECORD_MODES[d.record_mode] ?? d.record_mode}
                        </Chip>
                        {d.record_mode !== 'cname' && <span className="text-xs text-muted">{ADDRESS_SOURCES[d.address_source]}</span>}
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex items-center gap-1.5 font-mono text-xs">
                        <span className="flex flex-col">
                          {desired.length ? desired.map((v) => <span key={v}>{v}</span>) : <span className="text-muted">—</span>}
                        </span>
                        {drift && (
                          <Tooltip>
                            <Button isIconOnly size="sm" variant="ghost" aria-label="实际解析不一致">
                                <TriangleExclamation className="text-warning" />
                              </Button>
                            <Tooltip.Content>实际解析：{observed.join(', ') || '无记录'}</Tooltip.Content>
                          </Tooltip>
                        )}
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <StatusChip tone={d.last_error ? 'danger' : st.tone}>{st.text}</StatusChip>
                      <ErrorLine text={d.last_error} />
                    </Table.Cell>
                    <Table.Cell className="whitespace-nowrap text-sm">
                      <span title={fullTime(d.last_reconcile_unix)}>{d.last_reconcile_unix ? relativeTime(d.last_reconcile_unix) : '从未同步'}</span>
                      {d.enabled && d.next_reconcile_unix > 0 && (
                        <div className="text-xs text-muted" title={fullTime(d.next_reconcile_unix)}>
                          下次 {relativeTime(d.next_reconcile_unix)}
                        </div>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex justify-end gap-1">
                        <IconAction
                          icon={ArrowsRotateRight}
                          label="立即同步"
                          isPending={busy[d.id]}
                          isDisabled={d.state === 'deleting'}
                          onPress={() => void run(d.id, () => reconcileManagedDomain(d.id), '已开始同步', '同步失败')}
                        />
                        <RowMenu
                          items={[{ id: 'delete', label: '删除域名', icon: TrashBin, danger: true }]}
                          onAction={() => void requestDelete(d)}
                        />
                      </div>
                    </Table.Cell>
                  </Table.Row>
                )
              }}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>

      <AlertDialog.Backdrop isOpen={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialog.Container size="sm">
          <AlertDialog.Dialog>
            <AlertDialog.Header>
              <AlertDialog.Icon status="danger" />
              <AlertDialog.Heading>删除 {deleting?.fqdn}</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>Panel 创建的 DNS 记录要一起删除吗？</AlertDialog.Body>
            <AlertDialog.Footer className="flex-wrap">
              <Button variant="tertiary" onPress={() => setDeleting(null)}>
                取消
              </Button>
              <Button variant="secondary" onPress={() => deleting && finishDelete(deleting, false)}>
                保留记录
              </Button>
              <Button variant="danger" onPress={() => deleting && finishDelete(deleting, true)}>
                删除域名和记录
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>

      <CreateDomainModal
        isOpen={creating}
        onClose={() => onCreatingChange(false)}
        accounts={accounts}
        nodes={nodes}
        onCreated={onChanged}
      />
    </>
  )
}

function sameSet(a: string[], b: string[]): boolean {
  const norm = (v: string) => v.toLowerCase().replace(/\.$/, '')
  const sa = new Set(a.map(norm))
  const sb = new Set(b.map(norm))
  return sa.size === sb.size && [...sa].every((v) => sb.has(v))
}

type Mode = ManagedDomain['record_mode']
type Source = ManagedDomain['address_source']

function CreateDomainModal({
  isOpen,
  onClose,
  accounts,
  nodes,
  onCreated,
}: {
  isOpen: boolean
  onClose: () => void
  accounts: DNSAccount[]
  nodes: Node[]
  onCreated: () => void
}) {
  const [nodeId, setNodeId] = useState('')
  const [accountId, setAccountId] = useState('')
  const [host, setHost] = useState('')
  const [mode, setMode] = useState<Mode>('a')
  const [source, setSource] = useState<Source>('node_address')
  const [ipv4, setIpv4] = useState('')
  const [ipv6, setIpv6] = useState('')
  const [cname, setCname] = useState('')
  const [ttl, setTtl] = useState(300)
  const [showErrors, setShowErrors] = useState(false)
  const [saving, setSaving] = useState(false)

  const usable = accounts.filter((a) => a.enabled && a.zone)

  useEffect(() => {
    if (!isOpen) return
    setNodeId(nodes[0]?.id ?? '')
    setAccountId(usable[0]?.id ?? '')
    setHost('')
    setMode('a')
    setSource('node_address')
    setIpv4('')
    setIpv6('')
    setCname('')
    setTtl(300)
    setShowErrors(false)
    // Reset only when the modal opens.
  }, [isOpen])

  const zone = accounts.find((a) => a.id === accountId)?.zone ?? ''
  const isCname = mode === 'cname'
  const manual = isCname || source === 'manual'
  const wantV4 = manual && (mode === 'a' || mode === 'dual')
  const wantV6 = manual && (mode === 'aaaa' || mode === 'dual')
  const node = nodes.find((n) => n.id === nodeId)
  const probeBlocked = node?.control_mode === 'uplink'

  useEffect(() => {
    if (probeBlocked && source === 'agent_public') setSource('node_address')
  }, [probeBlocked, source])

  const errors = {
    node: nodeId ? '' : '选择节点',
    account: accountId ? '' : '选择 DNS 账号',
    host: host.trim() ? '' : '填写主机名',
    ipv4: wantV4 && !ipv4.trim() ? '填写 IPv4 地址' : '',
    ipv6: wantV6 && !ipv6.trim() ? '填写 IPv6 地址' : '',
    cname: isCname && !cname.trim() ? '填写目标域名' : '',
  }
  const err = (k: keyof typeof errors) => (showErrors ? errors[k] : '')

  async function submit() {
    if (Object.values(errors).some(Boolean)) {
      setShowErrors(true)
      return
    }
    setSaving(true)
    try {
      await createManagedDomain({
        node_id: nodeId,
        dns_account_id: accountId,
        fqdn: host.trim(),
        record_mode: mode,
        address_source: isCname ? 'manual' : source,
        manual_ipv4: wantV4 ? ipv4.trim() : undefined,
        manual_ipv6: wantV6 ? ipv6.trim() : undefined,
        manual_cname: isCname ? cname.trim() : undefined,
        ttl: ttl || 300,
      })
      toast.success('域名已添加，正在同步')
      onClose()
      onCreated()
    } catch (e) {
      toast.danger(errorText(e, '添加域名失败'))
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
            <Modal.Heading>添加域名</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField
                label="节点"
                value={nodeId}
                onChange={setNodeId}
                options={nodes.map((n) => ({ id: n.id, label: n.name, description: n.address }))}
                error={err('node')}
              />
              <SelectField
                label="DNS 账号"
                value={accountId}
                onChange={setAccountId}
                options={accounts.map((a) => ({
                  id: a.id,
                  label: a.name,
                  description: a.zone || '未配置区域',
                  disabled: !a.enabled || !a.zone,
                }))}
                error={err('account')}
              />
            </div>
            <TextField className="w-full" value={host} onChange={setHost} isInvalid={Boolean(err('host'))}>
              <Label>主机名</Label>
              <InputGroup>
                <InputGroup.Input placeholder="hk" className="font-mono text-sm" autoComplete="off" />
                {zone && !host.trim().endsWith(zone) && <InputGroup.Suffix className="font-mono text-sm text-muted">.{zone}</InputGroup.Suffix>}
              </InputGroup>
              {err('host') && <FieldError>{err('host')}</FieldError>}
            </TextField>
            <ChoiceField
              label="记录类型"
              value={mode}
              onChange={(v) => setMode(v as Mode)}
              options={[
                { id: 'a', label: 'A' },
                { id: 'aaaa', label: 'AAAA' },
                { id: 'dual', label: 'A + AAAA' },
                { id: 'cname', label: 'CNAME' },
              ]}
            />
            {!isCname && (
              <ChoiceField
                label="解析到"
                value={source}
                onChange={(v) => setSource(v as Source)}
                options={[
                  { id: 'node_address', label: '节点地址' },
                  { id: 'agent_public', label: 'Agent 探测', disabled: probeBlocked },
                  { id: 'manual', label: '手动填写' },
                ]}
              />
            )}
            {(wantV4 || wantV6) && (
              <div className="grid gap-4 sm:grid-cols-2">
                {wantV4 && <TextInput label="IPv4" value={ipv4} onChange={setIpv4} placeholder="203.0.113.10" mono error={err('ipv4')} />}
                {wantV6 && <TextInput label="IPv6" value={ipv6} onChange={setIpv6} placeholder="2001:db8::10" mono error={err('ipv6')} />}
              </div>
            )}
            {isCname && (
              <TextInput label="目标域名" value={cname} onChange={setCname} placeholder="edge.example.net" mono error={err('cname')} />
            )}
            <Advanced>
              <NumberInput label="TTL（秒）" value={ttl} onChange={setTtl} min={60} max={86400} className="w-40" />
            </Advanced>
          </Modal.Body>
          <Modal.Footer>
            <ModalActions onCancel={onClose} submitLabel="添加域名" pending={saving} onSubmit={() => void submit()} />
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
