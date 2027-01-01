import { useMemo, useState } from 'react'
import { Alert, Card, Chip, EmptyState, Skeleton, Table, toast } from '@heroui/react'
import { Key, ShieldCheck, ShieldExclamation } from '@gravity-ui/icons'
import { revokePKICertificate, type Node, type PKICertificate, type PKIStatus } from '@/api/client'
import { IconAction, StatusChip, errorText, relativeTime } from '@/components/common'
import { confirm } from '@/components/confirm'
import { expiryText, expiryTone, fullTime, pkiState, shortSerial } from './labels'
import { Cell2 } from '@/components/form'

type Props = {
  status: PKIStatus | null
  certificates: PKICertificate[]
  nodes: Node[]
  loaded: boolean
  onChanged: () => void
}

export function PKITab({ status, certificates, nodes, loaded, onChanged }: Props) {
  const [revoking, setRevoking] = useState('')
  const nodeName = useMemo(() => new Map(nodes.map((n) => [n.id, n.name])), [nodes])
  const now = Math.floor(Date.now() / 1000)
  const sorted = useMemo(
    () => [...certificates].map((c) => ({ ...c, id: c.serial })).sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active') || b.created_at_unix - a.created_at_unix),
    [certificates],
  )

  async function revoke(cert: PKICertificate) {
    const who = nodeName.get(cert.node_id ?? '') || cert.subject
    const ok = await confirm({
      title: `吊销 ${who} 的管理证书`,
      body: 'Panel 会立即停止信任该证书，节点需重新签发后才能连接。',
      action: '吊销证书',
      danger: true,
    })
    if (!ok) return
    setRevoking(cert.serial)
    try {
      await revokePKICertificate(cert.serial, 'revoked by administrator')
      toast.success('证书已吊销')
      onChanged()
    } catch (err) {
      toast.danger(errorText(err, '吊销证书失败'))
    } finally {
      setRevoking('')
    }
  }

  if (loaded && status && !status.enabled) {
    return (
      <Alert status="warning">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>管理面 PKI 未启用</Alert.Title>
        </Alert.Content>
      </Alert>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {status?.root_key_online && (
        <Alert status="warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>根 CA 私钥仍在 Panel 服务器上</Alert.Title>
            <Alert.Description>备份后将 pki/offline/root-ca.key 移到离线介质。</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        <CaCard title="根 CA" subject={status?.root_subject} notAfter={status?.root_not_after_unix} now={now} loading={!loaded} />
        <CaCard title="中间 CA" subject={status?.intermediate_subject} notAfter={status?.intermediate_not_after_unix} now={now} loading={!loaded} />
        <Card>
          <Card.Content className="gap-1">
            <span className="text-sm text-muted">有效证书</span>
            {!loaded ? (
              <Skeleton className="h-8 w-20 rounded-md" />
            ) : (
              <div className="flex items-baseline gap-3">
                <span className="text-2xl font-semibold tabular-nums">{status?.active_certificates ?? 0}</span>
                {(status?.expiring_certificates ?? 0) > 0 && (
                  <Chip size="sm" color="warning" variant="soft">
                    {status?.expiring_certificates} 张即将过期
                  </Chip>
                )}
              </div>
            )}
            {status?.agent_lifetime_seconds ? (
              <span className="text-xs text-muted">Agent 证书有效期 {Math.round(status.agent_lifetime_seconds / 86400)} 天</span>
            ) : null}
          </Card.Content>
        </Card>
      </div>

      <Table>
        <Table.ScrollContainer>
          <Table.Content aria-label="管理面证书" className="min-w-[760px]">
            <Table.Header>
              <Table.Column isRowHeader>节点</Table.Column>
              <Table.Column>序列号</Table.Column>
              <Table.Column>到期</Table.Column>
              <Table.Column>状态</Table.Column>
              <Table.Column className="w-16" aria-label="操作">
                {''}
              </Table.Column>
            </Table.Header>
            <Table.Body
              items={sorted}
              renderEmptyState={() => (
                <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                  <ShieldCheck className="size-6 text-muted" />
                  <span className="text-sm text-muted">{loaded ? '还没有签发管理证书' : '加载中…'}</span>
                </EmptyState>
              )}
            >
              {(c) => {
                const st = pkiState(c.status)
                const active = c.status === 'active'
                const tone = active ? expiryTone(c.not_after_unix, now) : 'default'
                return (
                  <Table.Row id={c.serial}>
                    <Table.Cell>
                      <Cell2 primary={nodeName.get(c.node_id ?? '') || c.node_id || c.subject} secondary={c.uri_san || c.profile} />
                    </Table.Cell>
                    <Table.Cell className="font-mono text-xs" >
                      <span title={c.serial}>{shortSerial(c.serial)}</span>
                    </Table.Cell>
                    <Table.Cell className="whitespace-nowrap text-sm">
                      <span title={fullTime(c.not_after_unix)} className={tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : active ? undefined : 'text-muted'}>
                        {active ? expiryText(c.not_after_unix, now) : relativeTime(c.not_after_unix)}
                      </span>
                      <div className="text-xs text-muted" title={fullTime(c.created_at_unix)}>
                        签发于 {relativeTime(c.created_at_unix)}
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <StatusChip tone={st.tone}>{st.text}</StatusChip>
                      {c.revoke_reason && c.status === 'revoked' && (
                        <p className="mt-1 max-w-xs truncate text-xs text-muted" title={c.revoke_reason}>
                          {c.revoke_reason}
                        </p>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex justify-end">
                        {active && (
                          <IconAction
                            icon={ShieldExclamation}
                            label="吊销证书"
                            variant="danger-soft"
                            isPending={revoking === c.serial}
                            onPress={() => void revoke(c)}
                          />
                        )}
                      </div>
                    </Table.Cell>
                  </Table.Row>
                )
              }}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>
    </div>
  )
}

function CaCard({ title, subject, notAfter, now, loading }: { title: string; subject?: string; notAfter?: number; now: number; loading: boolean }) {
  const tone = expiryTone(notAfter ?? 0, now)
  return (
    <Card>
      <Card.Content className="gap-1">
        <span className="flex items-center gap-1.5 text-sm text-muted">
          <Key className="size-3.5" />
          {title}
        </span>
        {loading ? (
          <Skeleton className="h-8 w-24 rounded-md" />
        ) : (
          <span
            className={`text-2xl font-semibold tabular-nums ${tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : ''}`}
            title={fullTime(notAfter)}
          >
            {notAfter ? expiryText(notAfter, now) : '—'}
          </span>
        )}
        <span className="truncate font-mono text-xs text-muted" title={subject}>
          {subject || '—'}
        </span>
      </Card.Content>
    </Card>
  )
}
