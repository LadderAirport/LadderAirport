import { useMemo } from 'react'
import { EmptyState, Table } from '@heroui/react'
import { Clock } from '@gravity-ui/icons'
import type { AutomationJob, ManagedDomain, ProtocolCertificate } from '@/api/client'
import { StatusChip, relativeTime } from '@/components/common'
import { JOB_TYPES, fullTime, jobState } from './labels'
import { Cell2, ErrorLine } from '@/components/form'

type Props = {
  jobs: AutomationJob[]
  domains: ManagedDomain[]
  certificates: ProtocolCertificate[]
  loaded: boolean
}

export function JobsTab({ jobs, domains, certificates, loaded }: Props) {
  const targetName = useMemo(() => {
    const m = new Map<string, string>()
    for (const d of domains) m.set(`managed_domain:${d.id}`, d.fqdn)
    for (const c of certificates) m.set(`protocol_certificate:${c.id}`, c.domains.join(', '))
    return m
  }, [domains, certificates])
  const sorted = useMemo(() => [...jobs].sort((a, b) => b.updated_at_unix - a.updated_at_unix), [jobs])

  return (
    <Table>
      <Table.ScrollContainer>
        <Table.Content aria-label="自动化任务" className="min-w-[720px]">
          <Table.Header>
            <Table.Column isRowHeader>任务</Table.Column>
            <Table.Column>状态</Table.Column>
            <Table.Column>尝试</Table.Column>
            <Table.Column>下次执行</Table.Column>
            <Table.Column>更新</Table.Column>
          </Table.Header>
          <Table.Body
            items={sorted}
            renderEmptyState={() => (
              <EmptyState className="flex flex-col items-center gap-3 py-10 text-center">
                <Clock className="size-6 text-muted" />
                <span className="text-sm text-muted">{loaded ? '没有任务' : '加载中…'}</span>
              </EmptyState>
            )}
          >
            {(j) => {
              const st = jobState(j.state)
              const waiting = j.state === 'pending' || j.state === 'retry_wait'
              return (
                <Table.Row id={j.id}>
                  <Table.Cell>
                    <Cell2
                      primary={JOB_TYPES[j.type] ?? j.type}
                      secondary={targetName.get(`${j.target_type}:${j.target_id}`) ?? j.target_id}
                    />
                  </Table.Cell>
                  <Table.Cell>
                    <StatusChip tone={st.tone}>{st.text}</StatusChip>
                    <ErrorLine text={j.last_error} />
                  </Table.Cell>
                  <Table.Cell className="tabular-nums">{j.attempt}</Table.Cell>
                  <Table.Cell className="whitespace-nowrap text-sm text-muted">
                    <span title={fullTime(j.next_run_unix)}>{waiting && j.next_run_unix ? relativeTime(j.next_run_unix) : '—'}</span>
                  </Table.Cell>
                  <Table.Cell className="whitespace-nowrap text-sm text-muted">
                    <span title={fullTime(j.updated_at_unix)}>{relativeTime(j.updated_at_unix)}</span>
                  </Table.Cell>
                </Table.Row>
              )
            }}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
    </Table>
  )
}
