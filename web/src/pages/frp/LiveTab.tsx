import { useMemo } from 'react'
import { Alert, Card, Chip, EmptyState, Table } from '@heroui/react'
import { Display, Route } from '@gravity-ui/icons'
import type { FRPObservations, ManagedFRPClient } from '@/api/client'
import { StatusChip, relativeTime } from '@/components/common'
import { formatBytes } from '@/lib/nodeDisplay'
import { Cell2 } from '@/components/form'
import { fullTime } from '../certificates/labels'
import { observedRemote } from './helpers'

export function LiveTab({ observations, clients, loaded }: { observations: FRPObservations; clients: ManagedFRPClient[]; loaded: boolean }) {
  const clientName = useMemo(() => new Map(clients.map((c) => [c.id, c.name])), [clients])
  const { proxies, node_errors: nodeErrors } = observations
  const sessions = observations.clients

  return (
    <div className="flex flex-col gap-6">
      {nodeErrors.length > 0 && (
        <Alert status="warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{nodeErrors.length} 个节点未返回实时数据</Alert.Title>
            <Alert.Description>
              {nodeErrors.map((e) => (
                <span key={e.node_id} className="block truncate" title={e.error}>
                  {e.node_name}：{e.error}
                </span>
              ))}
            </Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      <Card>
        <Card.Header className="flex-row items-center justify-between">
          <Card.Title>活跃代理</Card.Title>
          <Chip size="sm">{proxies.length}</Chip>
        </Card.Header>
        <Card.Content>
          <Table variant="secondary">
            <Table.ScrollContainer>
              <Table.Content aria-label="活跃代理" className="min-w-[760px]">
                <Table.Header>
                  <Table.Column isRowHeader>代理</Table.Column>
                  <Table.Column>节点</Table.Column>
                  <Table.Column>入口</Table.Column>
                  <Table.Column>状态</Table.Column>
                  <Table.Column>连接</Table.Column>
                  <Table.Column>今日流量 ↓/↑</Table.Column>
                </Table.Header>
                <Table.Body
                  items={proxies.map((p) => ({ ...p, key: `${p.node_id}:${p.type}:${p.name}` }))}
                  renderEmptyState={() => (
                    <EmptyState className="flex flex-col items-center gap-2 py-8 text-center">
                      <Route className="size-6 text-muted" />
                      <span className="text-sm text-muted">{loaded ? '没有活跃代理' : '加载中…'}</span>
                    </EmptyState>
                  )}
                >
                  {(p) => (
                    <Table.Row id={p.key}>
                      <Table.Cell>
                        <Cell2 primary={p.name} secondary={clientName.get(p.client_id) ?? (p.client_id || p.user || undefined)} />
                      </Table.Cell>
                      <Table.Cell className="text-sm">{p.node_name}</Table.Cell>
                      <Table.Cell>
                        <div className="flex items-center gap-1.5">
                          <Chip size="sm" variant="soft" className="uppercase">
                            {p.type}
                          </Chip>
                          <span className="font-mono text-xs">{observedRemote(p)}</span>
                        </div>
                      </Table.Cell>
                      <Table.Cell>
                        <StatusChip tone={p.status === 'online' || p.status === 'running' ? 'success' : 'warning'}>{p.status || '未知'}</StatusChip>
                      </Table.Cell>
                      <Table.Cell className="tabular-nums">{p.current_connections}</Table.Cell>
                      <Table.Cell className="whitespace-nowrap text-sm text-muted">
                        {formatBytes(p.traffic_in_bytes)} / {formatBytes(p.traffic_out_bytes)}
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
          <Card.Title>FRPS 上的客户端会话</Card.Title>
          <Chip size="sm">{sessions.length}</Chip>
        </Card.Header>
        <Card.Content>
          <Table variant="secondary">
            <Table.ScrollContainer>
              <Table.Content aria-label="客户端会话" className="min-w-[680px]">
                <Table.Header>
                  <Table.Column isRowHeader>客户端</Table.Column>
                  <Table.Column>节点</Table.Column>
                  <Table.Column>来源</Table.Column>
                  <Table.Column>版本</Table.Column>
                  <Table.Column>接入</Table.Column>
                </Table.Header>
                <Table.Body
                  items={sessions.map((s, i) => ({ ...s, key: `${s.node_id}:${s.run_id}:${i}` }))}
                  renderEmptyState={() => (
                    <EmptyState className="flex flex-col items-center gap-2 py-8 text-center">
                      <Display className="size-6 text-muted" />
                      <span className="text-sm text-muted">{loaded ? '没有客户端接入' : '加载中…'}</span>
                    </EmptyState>
                  )}
                >
                  {(s) => (
                    <Table.Row id={s.key}>
                      <Table.Cell>
                        <Cell2 primary={clientName.get(s.client_id) ?? (s.client_id || s.run_id)} secondary={s.hostname} />
                      </Table.Cell>
                      <Table.Cell className="text-sm">{s.node_name}</Table.Cell>
                      <Table.Cell className="font-mono text-xs">{s.client_ip || '—'}</Table.Cell>
                      <Table.Cell className="text-sm">
                        {s.version || '—'}
                        {s.wire_protocol && <span className="ml-1 text-xs text-muted">{s.wire_protocol}</span>}
                      </Table.Cell>
                      <Table.Cell className="whitespace-nowrap text-sm text-muted">
                        <span title={fullTime(s.connected_at_unix)}>{relativeTime(s.connected_at_unix)}</span>
                      </Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        </Card.Content>
      </Card>
    </div>
  )
}
