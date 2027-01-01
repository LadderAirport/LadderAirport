import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Button, Chip, Tabs } from '@heroui/react'
import { ArrowsRotateRight, Plus } from '@gravity-ui/icons'
import {
  getPKIStatus,
  listACMEAccounts,
  listAutomationJobs,
  listDNSAccounts,
  listDNSProviders,
  listManagedDomains,
  listNodes,
  listPKICertificates,
  listProtocolCertificates,
  type ACMEAccount,
  type AutomationJob,
  type DNSAccount,
  type DNSProviderMetadata,
  type ManagedDomain,
  type Node,
  type PKICertificate,
  type PKIStatus,
  type ProtocolCertificate,
} from '../api/client'
import { IconAction, LoadError, PageHeader, errorText } from '../components/common'
import { DomainsTab } from './certificates/DomainsTab'
import { CertsTab } from './certificates/CertsTab'
import { AccountsTab } from './certificates/AccountsTab'
import { PKITab } from './certificates/PKITab'
import { JobsTab } from './certificates/JobsTab'
import { DAY } from './certificates/labels'

const TABS = ['domains', 'certs', 'accounts', 'pki', 'jobs'] as const
type Tab = (typeof TABS)[number]

const BUSY_CERT = new Set(['pending', 'authorizing', 'installing', 'deploying'])

export default function Certificates() {
  const [params, setParams] = useSearchParams()
  const tab: Tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : 'domains'

  const [providers, setProviders] = useState<DNSProviderMetadata[]>([])
  const [dnsAccounts, setDnsAccounts] = useState<DNSAccount[]>([])
  const [domains, setDomains] = useState<ManagedDomain[]>([])
  const [acmeAccounts, setAcmeAccounts] = useState<ACMEAccount[]>([])
  const [certs, setCerts] = useState<ProtocolCertificate[]>([])
  const [jobs, setJobs] = useState<AutomationJob[]>([])
  const [nodes, setNodes] = useState<Node[]>([])
  const [pki, setPki] = useState<PKIStatus | null>(null)
  const [pkiCerts, setPkiCerts] = useState<PKICertificate[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState<'domain' | 'cert' | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const results = await Promise.allSettled([
      listDNSProviders(),
      listDNSAccounts(),
      listManagedDomains(),
      listACMEAccounts(),
      listProtocolCertificates(),
      listAutomationJobs(),
      listNodes(),
      getPKIStatus(),
      listPKICertificates(),
    ])
    const [p, d, m, a, c, j, n, ps, pc] = results
    if (p.status === 'fulfilled') setProviders(p.value ?? [])
    if (d.status === 'fulfilled') setDnsAccounts(d.value ?? [])
    if (m.status === 'fulfilled') setDomains(m.value ?? [])
    if (a.status === 'fulfilled') setAcmeAccounts(a.value ?? [])
    if (c.status === 'fulfilled') setCerts(c.value ?? [])
    if (j.status === 'fulfilled') setJobs(j.value ?? [])
    if (n.status === 'fulfilled') setNodes(n.value ?? [])
    if (ps.status === 'fulfilled') setPki(ps.value)
    if (pc.status === 'fulfilled') setPkiCerts(pc.value ?? [])
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    setError(failed ? errorText(failed.reason, '证书与域名数据加载失败') : '')
    setLoaded(true)
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Poll faster while DNS/ACME work is in flight.
  const inFlight =
    jobs.some((j) => j.state === 'pending' || j.state === 'running') ||
    domains.some((d) => d.state === 'pending' || d.state === 'deleting') ||
    certs.some((c) => BUSY_CERT.has(c.status))
  useEffect(() => {
    const timer = window.setInterval(() => void load(), inFlight ? 5_000 : 60_000)
    return () => window.clearInterval(timer)
  }, [load, inFlight])

  const now = Math.floor(Date.now() / 1000)
  const counts = useMemo(
    () => ({
      domains: domains.filter((d) => d.last_error || d.state === 'retry_wait').length,
      certs: certs.filter((c) => c.last_error || (c.not_after_unix > 0 && c.not_after_unix - now < 14 * DAY)).length,
      accounts:
        dnsAccounts.filter((a) => a.enabled && (a.last_test_error || !a.has_credentials || !a.zone)).length +
        acmeAccounts.filter((a) => a.status !== 'active').length,
      pki: (pki?.expiring_certificates ?? 0) + (pki?.root_key_online ? 1 : 0),
      jobs: jobs.filter((j) => j.state === 'failed' || j.state === 'retry_wait').length,
    }),
    [domains, certs, dnsAccounts, acmeAccounts, pki, jobs, now],
  )

  function setTab(next: Tab) {
    setParams(next === 'domains' ? {} : { tab: next }, { replace: true })
  }

  const primary =
    tab === 'domains' ? (
      <Button onPress={() => setCreating('domain')} isDisabled={!loaded}>
        <Plus />
        添加域名
      </Button>
    ) : tab === 'certs' ? (
      <Button onPress={() => setCreating('cert')} isDisabled={!loaded}>
        <Plus />
        申请证书
      </Button>
    ) : null

  const tabLabel = (label: string, count: number) => (
    <span className="flex items-center gap-1.5">
      {label}
      {count > 0 && (
        <Chip size="sm" color="warning" variant="soft">
          {count}
        </Chip>
      )}
    </span>
  )

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="证书与域名"
        actions={
          <>
            <IconAction icon={ArrowsRotateRight} label="刷新" variant="tertiary" size="md" isPending={loading} onPress={() => void load()} />
            {primary}
          </>
        }
      />
      <LoadError message={error} onRetry={() => void load()} />

      <Tabs selectedKey={tab} onSelectionChange={(k) => setTab(String(k) as Tab)}>
        <Tabs.ListContainer>
          <Tabs.List aria-label="证书与域名">
            <Tabs.Tab id="domains">
              {tabLabel('域名', counts.domains)}
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="certs">
              {tabLabel('证书', counts.certs)}
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="accounts">
              {tabLabel('账号', counts.accounts)}
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="pki">
              {tabLabel('管理面 PKI', counts.pki)}
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="jobs">
              {tabLabel('任务', counts.jobs)}
              <Tabs.Indicator />
            </Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>
        <Tabs.Panel id="domains" className="pt-4">
          <DomainsTab
            domains={domains}
            accounts={dnsAccounts}
            nodes={nodes}
            loaded={loaded}
            creating={creating === 'domain'}
            onCreatingChange={(open) => setCreating(open ? 'domain' : null)}
            onChanged={() => void load()}
          />
        </Tabs.Panel>
        <Tabs.Panel id="certs" className="pt-4">
          <CertsTab
            certificates={certs}
            domains={domains}
            acmeAccounts={acmeAccounts}
            nodes={nodes}
            loaded={loaded}
            creating={creating === 'cert'}
            onCreatingChange={(open) => setCreating(open ? 'cert' : null)}
            onChanged={() => void load()}
          />
        </Tabs.Panel>
        <Tabs.Panel id="accounts" className="pt-4">
          <AccountsTab
            providers={providers}
            dnsAccounts={dnsAccounts}
            acmeAccounts={acmeAccounts}
            loaded={loaded}
            onChanged={() => void load()}
          />
        </Tabs.Panel>
        <Tabs.Panel id="pki" className="pt-4">
          <PKITab status={pki} certificates={pkiCerts} nodes={nodes} loaded={loaded} onChanged={() => void load()} />
        </Tabs.Panel>
        <Tabs.Panel id="jobs" className="pt-4">
          <JobsTab jobs={jobs} domains={domains} certificates={certs} loaded={loaded} />
        </Tabs.Panel>
      </Tabs>
    </div>
  )
}
