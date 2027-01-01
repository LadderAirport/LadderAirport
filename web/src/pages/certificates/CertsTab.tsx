import { useEffect, useMemo, useState } from 'react'
import { Button, Chip, EmptyState, Modal, Table, toast } from '@heroui/react'
import { ArrowsRotateRight, ShieldCheck, TrashBin } from '@gravity-ui/icons'
import {
  createProtocolCertificate,
  deleteProtocolCertificate,
  issueProtocolCertificate,
  type ACMEAccount,
  type ManagedDomain,
  type Node,
  type ProtocolCertificate,
} from '@/api/client'
import { IconAction, StatusChip, errorText, relativeTime } from '@/components/common'
import { confirm } from '@/components/confirm'
import { certState, expiryText, expiryTone, fullTime } from './labels'
import { Cell2, ErrorLine, ModalActions, RowMenu, SelectField } from '@/components/form'

type Props = {
  certificates: ProtocolCertificate[]
  domains: ManagedDomain[]
  acmeAccounts: ACMEAccount[]
  nodes: Node[]
  loaded: boolean
  creating: boolean
  onCreatingChange: (open: boolean) => void
  onChanged: () => void
}

export function CertsTab({ certificates, domains, acmeAccounts, nodes, loaded, creating, onCreatingChange, onChanged }: Props) {
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const nodeName = useMemo(() => new Map(nodes.map((n) => [n.id, n.name])), [nodes])
  const acmeName = useMemo(() => new Map(acmeAccounts.map((a) => [a.id, a.name])), [acmeAccounts])
  const now = Math.floor(Date.now() / 1000)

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

  async function remove(cert: ProtocolCertificate) {
    const ok = await confirm({
      title: `删除 ${cert.domains[0] ?? '证书'} 的证书`,
      body: '入站仍在使用托管 TLS 时无法删除。节点上的证书文件不会被清除。',
      action: '删除证书',
      danger: true,
    })
    if (ok) void run(cert.id, () => deleteProtocolCertificate(cert.id), '证书已删除', '删除证书失败')
  }

  return (
    <>
      <Table>
        <Table.ScrollContainer>
          <Table.Content aria-label="协议证书" className="min-w-[820px]">
            <Table.Header>
              <Table.Column isRowHeader>域名</Table.Column>
              <Table.Column>状态</Table.Column>
              <Table.Column>剩余有效期</Table.Column>
              <Table.Column>续期</Table.Column>
              <Table.Column>ACME</Table.Column>
              <Table.Column className="w-24" aria-label="操作">
                {''}
              </Table.Column>
            </Table.Header>
            <Table.Body
              items={certificates}
              renderEmptyState={() => (
                <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                  <ShieldCheck className="size-6 text-muted" />
                  <span className="text-sm text-muted">{loaded ? '还没有协议证书' : '加载中…'}</span>
                  {loaded && (
                    <Button size="sm" variant="secondary" onPress={() => onCreatingChange(true)}>
                      申请证书
                    </Button>
                  )}
                </EmptyState>
              )}
            >
              {(c) => {
                const st = certState(c.status)
                const tone = expiryTone(c.not_after_unix, now)
                return (
                  <Table.Row id={c.id}>
                    <Table.Cell>
                      <Cell2 primary={c.domains.join(', ')} secondary={nodeName.get(c.node_id) ?? c.node_id} />
                    </Table.Cell>
                    <Table.Cell>
                      <StatusChip tone={c.last_error ? 'danger' : st.tone}>{st.text}</StatusChip>
                      <ErrorLine text={c.last_error} />
                    </Table.Cell>
                    <Table.Cell>
                      {c.not_after_unix ? (
                        <span title={fullTime(c.not_after_unix)}>
                          <Chip size="sm" variant="soft" color={tone === 'success' ? 'default' : tone}>
                            {expiryText(c.not_after_unix, now)}
                          </Chip>
                        </span>
                      ) : (
                        <span className="text-sm text-muted">未签发</span>
                      )}
                    </Table.Cell>
                    <Table.Cell className="whitespace-nowrap text-sm text-muted">
                      <span title={fullTime(c.renew_after_unix)}>{c.renew_after_unix ? relativeTime(c.renew_after_unix) : '—'}</span>
                      {c.revision > 0 && <span className="ml-2 font-mono text-xs">r{c.revision}</span>}
                    </Table.Cell>
                    <Table.Cell className="text-sm">{acmeName.get(c.acme_account_id) ?? '—'}</Table.Cell>
                    <Table.Cell>
                      <div className="flex justify-end gap-1">
                        <IconAction
                          icon={ArrowsRotateRight}
                          label={c.not_after_unix ? '立即续期' : '立即签发'}
                          isPending={busy[c.id]}
                          onPress={() => void run(c.id, () => issueProtocolCertificate(c.id), '已开始签发', '签发失败')}
                        />
                        <RowMenu items={[{ id: 'delete', label: '删除证书', icon: TrashBin, danger: true }]} onAction={() => void remove(c)} />
                      </div>
                    </Table.Cell>
                  </Table.Row>
                )
              }}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>

      <CreateCertModal
        isOpen={creating}
        onClose={() => onCreatingChange(false)}
        domains={domains}
        certificates={certificates}
        acmeAccounts={acmeAccounts}
        nodeName={nodeName}
        onCreated={onChanged}
      />
    </>
  )
}

function CreateCertModal({
  isOpen,
  onClose,
  domains,
  certificates,
  acmeAccounts,
  nodeName,
  onCreated,
}: {
  isOpen: boolean
  onClose: () => void
  domains: ManagedDomain[]
  certificates: ProtocolCertificate[]
  acmeAccounts: ACMEAccount[]
  nodeName: Map<string, string>
  onCreated: () => void
}) {
  const [domainId, setDomainId] = useState('')
  const [accountId, setAccountId] = useState('')
  const [saving, setSaving] = useState(false)

  const covered = useMemo(() => new Set(certificates.map((c) => c.managed_domain_id)), [certificates])
  const domainOptions = domains
    .filter((d) => d.state !== 'deleting')
    .map((d) => ({
      id: d.id,
      label: d.fqdn,
      description: covered.has(d.id) ? '已有证书' : d.state !== 'ready' ? '域名未就绪' : nodeName.get(d.node_id),
      disabled: d.state !== 'ready' || !d.enabled,
    }))
  const accountOptions = acmeAccounts.map((a) => ({
    id: a.id,
    label: a.name,
    description: a.status === 'active' ? a.directory_url : '未注册',
    disabled: a.status !== 'active',
  }))

  useEffect(() => {
    if (!isOpen) return
    setDomainId(domainOptions.find((o) => !o.disabled && !covered.has(o.id))?.id ?? domainOptions.find((o) => !o.disabled)?.id ?? '')
    setAccountId(accountOptions.find((o) => !o.disabled)?.id ?? '')
    // Reset only when the modal opens.
  }, [isOpen])

  const domain = domains.find((d) => d.id === domainId)

  async function submit() {
    if (!domain || !accountId) return
    setSaving(true)
    try {
      await createProtocolCertificate({ node_id: domain.node_id, managed_domain_id: domain.id, acme_account_id: accountId })
      toast.success('证书已开始签发')
      onClose()
      onCreated()
    } catch (e) {
      toast.danger(errorText(e, '申请证书失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && !saving && onClose()}>
      <Modal.Container size="sm">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>申请证书</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <SelectField
              label="域名"
              value={domainId}
              onChange={setDomainId}
              options={domainOptions}
              placeholder={domainOptions.length ? '选择域名' : '还没有托管域名'}
            />
            <SelectField
              label="ACME 账号"
              value={accountId}
              onChange={setAccountId}
              options={accountOptions}
              placeholder={accountOptions.length ? '选择账号' : '还没有 ACME 账号'}
            />
          </Modal.Body>
          <Modal.Footer>
            <ModalActions
              onCancel={onClose}
              submitLabel="申请证书"
              pending={saving}
              isDisabled={!domain || !accountId}
              onSubmit={() => void submit()}
            />
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
