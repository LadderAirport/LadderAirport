import { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ConfirmModal } from '@/components/ui/confirm-modal'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Activity,
  ArrowUpCircle,
  Copy,
  Edit,
  KeyRound,
  Laptop,
  Loader2,
  Plus,
  RefreshCw,
  Route,
  Trash2,
} from 'lucide-react'
import {
  createFRPClient,
  createFRPTunnel,
  deleteFRPClient,
  deleteFRPTunnel,
  getFRPLatestRelease,
  getFRPObservations,
  getSettings,
  listFRPClients,
  listFRPNodes,
  listFRPTunnels,
  revealFRPClientToken,
  rotateFRPClientToken,
  toggleFRPTunnel,
  updateFRPClient,
  updateFRPTunnel,
  upgradeFRPClient,
  type FRPLatestRelease,
  type FRPNodeSummary,
  type FRPObservations,
  type ManagedFRPClient,
  type ManagedFRPTunnel,
} from '../api/client'
import { toast } from '../lib/toast'

const PROXY_TYPES = ['tcp', 'udp', 'http', 'https', 'tcpmux', 'stcp', 'xtcp', 'sudp'] as const

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let idx = 0
  let val = bytes
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`
}

function formatRelative(unixSec: number): string {
  if (!unixSec) return '从未'
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSec)
  if (diff < 10) return '刚刚'
  if (diff < 60) return `${diff} 秒前`
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  return new Date(unixSec * 1000).toLocaleString('zh-CN')
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

type ClientEditor = {
  open: boolean
  id: string | null
  name: string
  note: string
  enabled: boolean
}

const CLOSED_CLIENT_EDITOR: ClientEditor = {
  open: false,
  id: null,
  name: '',
  note: '',
  enabled: true,
}

type TunnelEditor = {
  open: boolean
  id: string | null
  node_id: string
  client_id: string
  name: string
  type: string
  local_ip: string
  local_port: number
  remote_port: number
  domainsText: string
  subdomain: string
  locationsText: string
  host_header_rewrite: string
  http_user: string
  http_password: string
  route_by_http_user: string
  multiplexer: string
  secret_key: string
  allowUsersText: string
  proxy_protocol_version: string
  use_encryption: boolean
  use_compression: boolean
  bandwidth_limit: string
  enabled: boolean
}

function emptyTunnelEditor(nodeId: string, clientId: string): TunnelEditor {
  return {
    open: true,
    id: null,
    node_id: nodeId,
    client_id: clientId,
    name: '',
    type: 'tcp',
    local_ip: '127.0.0.1',
    local_port: 80,
    remote_port: 20001,
    domainsText: '',
    subdomain: '',
    locationsText: '',
    host_header_rewrite: '',
    http_user: '',
    http_password: '',
    route_by_http_user: '',
    multiplexer: 'httpconnect',
    secret_key: '',
    allowUsersText: '',
    proxy_protocol_version: '',
    use_encryption: false,
    use_compression: false,
    bandwidth_limit: '',
    enabled: true,
  }
}

export default function FRPTunnels() {
  const [nodes, setNodes] = useState<FRPNodeSummary[]>([])
  const [clients, setClients] = useState<ManagedFRPClient[]>([])
  const [tunnels, setTunnels] = useState<ManagedFRPTunnel[]>([])
  const [observations, setObservations] = useState<FRPObservations>({
    clients: [],
    proxies: [],
    node_errors: [],
  })
  const [publicBaseURL, setPublicBaseURL] = useState('')
  const [loading, setLoading] = useState(true)
  const [obsLoading, setObsLoading] = useState(false)
  const [loadError, setLoadError] = useState('')

  const [clientEditor, setClientEditor] = useState<ClientEditor>(CLOSED_CLIENT_EDITOR)
  const [clientSaving, setClientSaving] = useState(false)
  const [deleteClientTarget, setDeleteClientTarget] = useState<ManagedFRPClient | null>(null)
  const [tokenDialog, setTokenDialog] = useState<{
    client: ManagedFRPClient
    token: string
    rotating?: boolean
  } | null>(null)
  const [latestRelease, setLatestRelease] = useState<FRPLatestRelease | null>(null)
  const [upgradeDialog, setUpgradeDialog] = useState<{
    client: ManagedFRPClient
    version: string
    download_url: string
    sha256: string
    busy: boolean
  } | null>(null)

  const [tunnelEditor, setTunnelEditor] = useState<TunnelEditor | null>(null)
  const [tunnelSaving, setTunnelSaving] = useState(false)
  const [deleteTunnelTarget, setDeleteTunnelTarget] = useState<ManagedFRPTunnel | null>(null)

  const enabledFRPNodes = useMemo(() => nodes.filter((n) => n.enabled), [nodes])
  const nodeByID = useMemo(() => new Map(nodes.map((n) => [n.node_id, n])), [nodes])
  const selectedTunnelNode = tunnelEditor ? nodeByID.get(tunnelEditor.node_id) : undefined

  const isTypeAllowedOnNode = useCallback(
    (type: string, node?: FRPNodeSummary) => {
      if (!node || !node.enabled) return false
      if (type === 'http') return (node.vhost_http_port || 0) > 0
      if (type === 'https') return (node.vhost_https_port || 0) > 0
      if (type === 'tcpmux') return (node.tcpmux_httpconnect_port || 0) > 0
      return true
    },
    [],
  )

  const disabledReasonForType = useCallback(
    (type: string, node?: FRPNodeSummary): string => {
      if (!node || !node.enabled) return '节点未启用 FRPS'
      if (type === 'http' && !(node.vhost_http_port > 0)) return '节点未配置 Vhost HTTP 端口'
      if (type === 'https' && !(node.vhost_https_port > 0)) return '节点未配置 Vhost HTTPS 端口'
      if (type === 'tcpmux' && !(node.tcpmux_httpconnect_port > 0)) return '节点未配置 TCPMux 端口'
      return ''
    },
    [],
  )
  const proxyByKey = useMemo(
    () => new Map(observations.proxies.map((p) => [`${p.node_id}:${p.name}`, p])),
    [observations.proxies],
  )

  const panelBaseURL = useMemo(
    () => (publicBaseURL ? publicBaseURL.replace(/\/+$/, '') : window.location.origin),
    [publicBaseURL],
  )

  const loadObservations = useCallback(async () => {
    setObsLoading(true)
    try {
      setObservations(await getFRPObservations())
    } catch (err) {
      toast.error(errorText(err, '刷新实时观测失败'))
    } finally {
      setObsLoading(false)
    }
  }, [])

  const loadAll = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const [ns, cs, ts, st, rel] = await Promise.all([
        listFRPNodes(),
        listFRPClients(),
        listFRPTunnels(),
        getSettings(),
        getFRPLatestRelease().catch(() => null),
      ])
      setNodes(ns ?? [])
      setClients(cs ?? [])
      setTunnels(ts ?? [])
      setPublicBaseURL(st.public_base_url || '')
      if (rel) setLatestRelease(rel)
    } catch (err) {
      setLoadError(errorText(err, '加载 FRP 数据失败'))
    } finally {
      setLoading(false)
    }
    void loadObservations()
  }, [loadObservations])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  async function copy(text: string, msg = '已复制到剪贴板') {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(msg)
    } catch {
      toast.error('复制失败，请手动复制')
    }
  }

  async function saveClient() {
    const name = clientEditor.name.trim()
    if (!name) {
      toast.error('请填写客户端名称')
      return
    }
    setClientSaving(true)
    try {
      if (clientEditor.id) {
        const updated = await updateFRPClient(clientEditor.id, {
          name,
          note: clientEditor.note,
          enabled: clientEditor.enabled,
        })
        setClients((cur) => cur.map((c) => (c.id === updated.id ? updated : c)))
        toast.success('客户端已更新')
        setClientEditor(CLOSED_CLIENT_EDITOR)
      } else {
        const res = await createFRPClient({
          name,
          note: clientEditor.note,
          enabled: clientEditor.enabled,
        })
        setClients((cur) => [...cur, res.client])
        setClientEditor(CLOSED_CLIENT_EDITOR)
        setTokenDialog({ client: res.client, token: res.generated_token })
        toast.success('客户端已创建')
      }
    } catch (err) {
      toast.error(errorText(err, '保存客户端失败'))
    } finally {
      setClientSaving(false)
    }
  }

  async function openClientToken(client: ManagedFRPClient) {
    try {
      const res = await revealFRPClientToken(client.id)
      setTokenDialog({ client, token: res.client_token })
    } catch (err) {
      toast.error(errorText(err, '读取客户端令牌失败'))
    }
  }

  async function rotateClientTokenNow() {
    if (!tokenDialog) return
    setTokenDialog({ ...tokenDialog, rotating: true })
    try {
      const res = await rotateFRPClientToken(tokenDialog.client.id)
      setTokenDialog({ client: tokenDialog.client, token: res.client_token })
      toast.success('客户端令牌已轮换，请使用新命令重启客户端')
    } catch (err) {
      setTokenDialog({ ...tokenDialog, rotating: false })
      toast.error(errorText(err, '轮换令牌失败'))
    }
  }

  async function submitUpgrade() {
    if (!upgradeDialog || upgradeDialog.busy) return
    const target = upgradeDialog
    setUpgradeDialog({ ...target, busy: true })
    try {
      const res = await upgradeFRPClient(target.client.id, {
        version: target.version.trim() || 'latest',
        download_url: target.download_url.trim() || undefined,
        sha256: target.sha256.trim() || undefined,
      })
      toast.success(res.message || `已向客户端下发升级至 ${res.version}，请稍候刷新查看新版本`)
      setUpgradeDialog(null)
      window.setTimeout(() => void loadAll(), 3000)
    } catch (err) {
      setUpgradeDialog({ ...target, busy: false })
      toast.error(errorText(err, '远程升级失败'))
    }
  }

  async function confirmDeleteClient() {
    if (!deleteClientTarget) return
    const target = deleteClientTarget
    setDeleteClientTarget(null)
    try {
      await deleteFRPClient(target.id)
      setClients((cur) => cur.filter((c) => c.id !== target.id))
      setTunnels((cur) => cur.filter((t) => t.client_id !== target.id))
      toast.success('客户端已删除')
    } catch (err) {
      toast.error(errorText(err, '删除客户端失败'))
    }
  }

  function openEditTunnel(t: ManagedFRPTunnel) {
    setTunnelEditor({
      open: true,
      id: t.id,
      node_id: t.node_id,
      client_id: t.client_id,
      name: t.name,
      type: t.type,
      local_ip: t.local_ip,
      local_port: t.local_port,
      remote_port: t.remote_port,
      domainsText: (t.custom_domains ?? []).join(', '),
      subdomain: t.subdomain ?? '',
      locationsText: (t.locations ?? []).join(', '),
      host_header_rewrite: t.host_header_rewrite ?? '',
      http_user: t.http_user ?? '',
      http_password: t.http_password ?? '',
      route_by_http_user: t.route_by_http_user ?? '',
      multiplexer: t.multiplexer || 'httpconnect',
      secret_key: t.secret_key ?? '',
      allowUsersText: (t.allow_users ?? []).join(', '),
      proxy_protocol_version: t.proxy_protocol_version ?? '',
      use_encryption: t.use_encryption,
      use_compression: t.use_compression,
      bandwidth_limit: t.bandwidth_limit ?? '',
      enabled: t.enabled,
    })
  }

  async function saveTunnel() {
    if (!tunnelEditor) return
    const splitCSV = (raw: string) =>
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    const payload: Partial<ManagedFRPTunnel> = {
      node_id: tunnelEditor.node_id,
      client_id: tunnelEditor.client_id,
      name: tunnelEditor.name.trim(),
      type: tunnelEditor.type,
      local_ip: tunnelEditor.local_ip.trim() || '127.0.0.1',
      local_port: Number(tunnelEditor.local_port),
      remote_port: Number(tunnelEditor.remote_port) || 0,
      custom_domains: splitCSV(tunnelEditor.domainsText),
      subdomain: tunnelEditor.subdomain.trim(),
      locations: splitCSV(tunnelEditor.locationsText),
      host_header_rewrite: tunnelEditor.host_header_rewrite.trim(),
      http_user: tunnelEditor.http_user.trim(),
      http_password: tunnelEditor.http_password.trim(),
      route_by_http_user: tunnelEditor.route_by_http_user.trim(),
      multiplexer: tunnelEditor.multiplexer.trim(),
      secret_key: tunnelEditor.secret_key.trim(),
      allow_users: splitCSV(tunnelEditor.allowUsersText),
      proxy_protocol_version: tunnelEditor.proxy_protocol_version,
      use_encryption: tunnelEditor.use_encryption,
      use_compression: tunnelEditor.use_compression,
      bandwidth_limit: tunnelEditor.bandwidth_limit.trim(),
      enabled: tunnelEditor.enabled,
    }
    setTunnelSaving(true)
    try {
      if (tunnelEditor.id) {
        const updated = await updateFRPTunnel(tunnelEditor.id, payload)
        setTunnels((cur) => cur.map((item) => (item.id === updated.id ? updated : item)))
        toast.success('隧道已更新，在线客户端将自动热重载')
      } else {
        const created = await createFRPTunnel(payload)
        setTunnels((cur) => [...cur, created])
        toast.success('隧道已创建，在线客户端将自动热重载')
      }
      setTunnelEditor(null)
    } catch (err) {
      toast.error(errorText(err, '保存隧道失败'))
    } finally {
      setTunnelSaving(false)
    }
  }

  async function confirmDeleteTunnel() {
    if (!deleteTunnelTarget) return
    const target = deleteTunnelTarget
    setDeleteTunnelTarget(null)
    try {
      await deleteFRPTunnel(target.id)
      setTunnels((cur) => cur.filter((item) => item.id !== target.id))
      toast.success('隧道已删除')
    } catch (err) {
      toast.error(errorText(err, '删除隧道失败'))
    }
  }

  const totalConns = observations.proxies.reduce((acc, p) => acc + (p.current_connections || 0), 0)
  const totalIn = observations.proxies.reduce((acc, p) => acc + (p.traffic_in_bytes || 0), 0)
  const totalOut = observations.proxies.reduce((acc, p) => acc + (p.traffic_out_bytes || 0), 0)
  const onlineClientCount = clients.filter((c) => c.status === 'online').length

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">FRP 内网穿透</h1>
          <p className="text-sm text-muted-foreground mt-1">
            复用节点内嵌 FRPS，集中下发隧道配置到 ladder-frpc 并实时观测接入与流量。
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </Button>
      </div>

      {loadError && (
        <Alert variant="destructive">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>启用 FRPS 的节点</CardDescription>
            <CardTitle className="text-2xl">
              {enabledFRPNodes.length} / {nodes.length}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>在线客户端</CardDescription>
            <CardTitle className="text-2xl">
              {onlineClientCount} / {clients.length}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>活跃代理 / 隧道总数</CardDescription>
            <CardTitle className="text-2xl">
              {observations.proxies.length} / {tunnels.length}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>当前连接 / 今日流量</CardDescription>
            <CardTitle className="text-lg">
              {totalConns} · ↓{formatBytes(totalIn)} / ↑{formatBytes(totalOut)}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      {enabledFRPNodes.length === 0 && !loading && (
        <Alert>
          <AlertDescription>
            当前还没有节点启用 FRPS。请先到「节点」页面打开目标节点详情的「FRPS」页签启用内嵌 FRPS，再在此处创建隧道。
          </AlertDescription>
        </Alert>
      )}

      <Tabs defaultValue="tunnels" className="space-y-4">
        <TabsList>
          <TabsTrigger value="tunnels" className="gap-1.5">
            <Route className="h-4 w-4" />
            隧道管理 ({tunnels.length})
          </TabsTrigger>
          <TabsTrigger value="clients" className="gap-1.5">
            <Laptop className="h-4 w-4" />
            客户端 ({clients.length})
          </TabsTrigger>
          <TabsTrigger value="observations" className="gap-1.5">
            <Activity className="h-4 w-4" />
            实时观测 ({observations.proxies.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="tunnels" className="space-y-4">
          <div className="flex justify-end">
            <Button
              size="sm"
              disabled={enabledFRPNodes.length === 0 || clients.length === 0}
              onClick={() =>
                setTunnelEditor(
                  emptyTunnelEditor(enabledFRPNodes[0]?.node_id ?? '', clients[0]?.id ?? ''),
                )
              }
            >
              <Plus className="h-4 w-4 mr-1.5" />
              新建隧道
            </Button>
          </div>
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-muted/40 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3">隧道名</th>
                    <th className="px-4 py-3">协议</th>
                    <th className="px-4 py-3">节点 / 客户端</th>
                    <th className="px-4 py-3">映射关系</th>
                    <th className="px-4 py-3">实时状态 / 流量</th>
                    <th className="px-4 py-3">启用</th>
                    <th className="px-4 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {tunnels.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">
                        {enabledFRPNodes.length === 0 || clients.length === 0
                          ? '请先在节点开启 FRPS 并创建一个客户端'
                          : '暂无隧道配置，点击右上角新建'}
                      </td>
                    </tr>
                  )}
                  {tunnels.map((t) => {
                    const live = proxyByKey.get(`${t.node_id}:${t.name}`)
                    const targetNode = nodeByID.get(t.node_id)
                    const unsupportedReason =
                      disabledReasonForType(t.type, targetNode) ||
                      ((t.type === 'http' || t.type === 'https' || t.type === 'tcpmux') &&
                      Boolean(t.subdomain) &&
                      !targetNode?.subdomain_host
                        ? '节点未配置 subdomain_host'
                        : '')
                    return (
                      <tr key={t.id} className="hover:bg-muted/30">
                        <td className="px-4 py-3 font-medium">
                          {t.name}
                          {unsupportedReason && (
                            <div className="text-xs font-normal text-amber-600 dark:text-amber-400 mt-0.5">
                              未生成下发：{unsupportedReason}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant="secondary" className="font-mono uppercase text-xs">
                            {t.type}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <div>{t.node_name || t.node_id}</div>
                          <div className="text-muted-foreground">{t.client_name || t.client_id}</div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs">
                          {t.local_ip}:{t.local_port} →{' '}
                          {t.type === 'tcp' || t.type === 'udp'
                            ? `:${t.remote_port}`
                            : t.custom_domains?.length
                              ? t.custom_domains.join(', ')
                              : t.subdomain || t.type}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          {live ? (
                            <div className="space-y-0.5">
                              <Badge variant="default">在线</Badge>
                              <div className="text-muted-foreground">
                                连接 {live.current_connections} · ↓{formatBytes(live.traffic_in_bytes)} / ↑
                                {formatBytes(live.traffic_out_bytes)}
                              </div>
                            </div>
                          ) : (
                            <Badge variant="outline">{t.enabled ? '等待接入' : '已停用'}</Badge>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <Switch
                            checked={t.enabled}
                            onCheckedChange={async (checked) => {
                              try {
                                const updated = await toggleFRPTunnel(t.id, checked)
                                setTunnels((cur) =>
                                  cur.map((item) => (item.id === updated.id ? updated : item)),
                                )
                                toast.success(checked ? '隧道已启用' : '隧道已停用')
                              } catch (err) {
                                toast.error(errorText(err, '切换状态失败'))
                              }
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 text-right space-x-1 whitespace-nowrap">
                          <Button variant="ghost" size="sm" onClick={() => openEditTunnel(t)}>
                            <Edit className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setDeleteTunnelTarget(t)}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="clients" className="space-y-4">
          <div className="flex justify-end">
            <Button
              size="sm"
              onClick={() =>
                setClientEditor({ open: true, id: null, name: '', note: '', enabled: true })
              }
            >
              <Plus className="h-4 w-4 mr-1.5" />
              新建客户端
            </Button>
          </div>
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-muted/40 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3">客户端名称</th>
                    <th className="px-4 py-3">在线 / 配置收敛</th>
                    <th className="px-4 py-3">接入 IP / 主机</th>
                    <th className="px-4 py-3">平台 / 版本</th>
                    <th className="px-4 py-3">隧道数</th>
                    <th className="px-4 py-3">最后心跳</th>
                    <th className="px-4 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {clients.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">
                        暂无客户端，点击右上角新建并复制一键启动命令
                      </td>
                    </tr>
                  )}
                  {clients.map((c) => {
                    const synced =
                      Boolean(c.expected_config_hash) &&
                      c.expected_config_hash === c.applied_config_hash
                    return (
                      <tr key={c.id} className="hover:bg-muted/30">
                        <td className="px-4 py-3">
                          <div className="font-medium">{c.name}</div>
                          {c.note && <div className="text-xs text-muted-foreground">{c.note}</div>}
                        </td>
                        <td className="px-4 py-3 space-x-1.5">
                          <Badge variant={c.status === 'online' ? 'default' : 'outline'}>
                            {!c.enabled ? '已停用' : c.status === 'online' ? '在线' : c.status === 'offline' ? '离线' : '未接入'}
                          </Badge>
                          {c.status === 'online' && (
                            <Badge variant={synced ? 'secondary' : 'outline'}>
                              {synced ? '已同步' : '同步中'}
                            </Badge>
                          )}
                          {c.last_error && (
                            <div className="text-xs text-destructive mt-1 max-w-xs truncate">
                              {c.last_error}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs">
                          <div>{c.last_ip || '-'}</div>
                          <div className="text-muted-foreground font-sans">{c.hostname || '-'}</div>
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">
                          {c.os ? `${c.os}/${c.arch}` : '-'}
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span>{c.version || '-'}</span>
                            {c.frp_version && (
                              <span className="text-[11px] opacity-75">frp {c.frp_version}</span>
                            )}
                            {latestRelease?.version &&
                              c.version &&
                              c.version !== latestRelease.version && (
                                <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                                  最新 {latestRelease.version}
                                </Badge>
                              )}
                          </div>
                        </td>
                        <td className="px-4 py-3">{c.tunnel_count}</td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">
                          {formatRelative(c.last_seen_unix)}
                        </td>
                        <td className="px-4 py-3 text-right space-x-1 whitespace-nowrap">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void openClientToken(c)}
                          >
                            <KeyRound className="h-3.5 w-3.5 mr-1" />
                            启动命令
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={c.status !== 'online'}
                            title={c.status !== 'online' ? '仅在线客户端支持远程平滑升级' : '远程平滑升级客户端'}
                            onClick={() =>
                              setUpgradeDialog({
                                client: c,
                                version: latestRelease?.version || 'latest',
                                download_url: '',
                                sha256: '',
                                busy: false,
                              })
                            }
                          >
                            <ArrowUpCircle className="h-3.5 w-3.5 mr-1" />
                            升级
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              setClientEditor({
                                open: true,
                                id: c.id,
                                name: c.name,
                                note: c.note,
                                enabled: c.enabled,
                              })
                            }
                          >
                            <Edit className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setDeleteClientTarget(c)}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="observations" className="space-y-4">
          <div className="flex justify-end">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadObservations()}
              disabled={obsLoading}
            >
              {obsLoading ? (
                <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4 mr-1.5" />
              )}
              拉取节点实时状态
            </Button>
          </div>

          {observations.node_errors.length > 0 && (
            <Alert>
              <AlertDescription className="space-y-1 text-xs">
                {observations.node_errors.map((e) => (
                  <div key={e.node_id}>
                    节点「{e.node_name}」实时查询未返回：{e.error}
                  </div>
                ))}
              </AlertDescription>
            </Alert>
          )}

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                FRPS 侧在线客户端（{observations.clients.length}）
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-muted/40 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2.5">节点</th>
                    <th className="px-4 py-2.5">Client ID</th>
                    <th className="px-4 py-2.5">接入 IP</th>
                    <th className="px-4 py-2.5">主机名</th>
                    <th className="px-4 py-2.5">协议 / 版本</th>
                    <th className="px-4 py-2.5">接入时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {observations.clients.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-muted-foreground">
                        当前暂无在线 FRPC 客户端接入
                      </td>
                    </tr>
                  )}
                  {observations.clients.map((cl, idx) => (
                    <tr key={`${cl.node_id}-${cl.run_id}-${idx}`}>
                      <td className="px-4 py-2.5">{cl.node_name}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">{cl.client_id || cl.run_id}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">{cl.client_ip || '-'}</td>
                      <td className="px-4 py-2.5 text-xs">{cl.hostname || '-'}</td>
                      <td className="px-4 py-2.5 text-xs text-muted-foreground">
                        {cl.wire_protocol || '-'} / {cl.version || '-'}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-muted-foreground">
                        {formatRelative(cl.connected_at_unix)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                FRPS 侧活跃代理映射（{observations.proxies.length}）
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-muted/40 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2.5">节点</th>
                    <th className="px-4 py-2.5">代理名称</th>
                    <th className="px-4 py-2.5">协议</th>
                    <th className="px-4 py-2.5">Client ID</th>
                    <th className="px-4 py-2.5">远端入口</th>
                    <th className="px-4 py-2.5">活跃连接</th>
                    <th className="px-4 py-2.5">今日入 / 出站</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {observations.proxies.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-muted-foreground">
                        当前暂无活跃代理
                      </td>
                    </tr>
                  )}
                  {observations.proxies.map((p, idx) => (
                    <tr key={`${p.node_id}-${p.type}-${p.name}-${idx}`}>
                      <td className="px-4 py-2.5">{p.node_name}</td>
                      <td className="px-4 py-2.5 font-medium">{p.name}</td>
                      <td className="px-4 py-2.5 font-mono text-xs uppercase">{p.type}</td>
                      <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                        {p.client_id || '-'}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs">
                        {p.remote_port
                          ? `:${p.remote_port}`
                          : p.custom_domains?.length
                            ? p.custom_domains.join(', ')
                            : p.subdomain || '-'}
                      </td>
                      <td className="px-4 py-2.5">{p.current_connections}</td>
                      <td className="px-4 py-2.5 text-xs text-muted-foreground">
                        {formatBytes(p.traffic_in_bytes)} / {formatBytes(p.traffic_out_bytes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Client editor dialog */}
      <Dialog
        open={clientEditor.open}
        onOpenChange={(open) => !open && setClientEditor(CLOSED_CLIENT_EDITOR)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{clientEditor.id ? '编辑 FRP 客户端' : '新建 FRP 客户端'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>客户端名称</Label>
              <Input
                value={clientEditor.name}
                onChange={(e) => setClientEditor({ ...clientEditor, name: e.target.value })}
                placeholder="例如 home-nas"
              />
            </div>
            <div className="space-y-1.5">
              <Label>备注</Label>
              <Input
                value={clientEditor.note}
                onChange={(e) => setClientEditor({ ...clientEditor, note: e.target.value })}
              />
            </div>
            <div className="flex items-center justify-between">
              <Label>启用客户端</Label>
              <Switch
                checked={clientEditor.enabled}
                onCheckedChange={(checked) =>
                  setClientEditor({ ...clientEditor, enabled: checked })
                }
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setClientEditor(CLOSED_CLIENT_EDITOR)}>
              取消
            </Button>
            <Button onClick={() => void saveClient()} loading={clientSaving}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Client token / launch command dialog */}
      <Dialog open={Boolean(tokenDialog)} onOpenChange={(open) => !open && setTokenDialog(null)}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>客户端「{tokenDialog?.client.name}」一键启动命令</DialogTitle>
          </DialogHeader>
          {tokenDialog && (
            <div className="space-y-4 text-sm">
              <p className="text-xs text-muted-foreground">
                在目标内网设备上运行以下命令，<code>ladder-frpc</code> 将自动拉取该客户端名下的全部隧道并热更新：
              </p>
              <div className="flex gap-2">
                <code className="flex-1 p-3 rounded-md bg-muted font-mono text-xs break-all">
                  ladder-frpc -panel {panelBaseURL} -f {tokenDialog.token}
                </code>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() =>
                    void copy(
                      `ladder-frpc -panel ${panelBaseURL} -f ${tokenDialog.token}`,
                      '启动命令已复制',
                    )
                  }
                >
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
              <div className="flex items-center justify-between pt-2">
                <span className="text-xs text-muted-foreground">
                  轮换令牌后，旧客户端需改用新命令重启。
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  loading={Boolean(tokenDialog.rotating)}
                  onClick={() => void rotateClientTokenNow()}
                >
                  轮换令牌
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Client remote smooth upgrade dialog */}
      <Dialog
        open={Boolean(upgradeDialog)}
        onOpenChange={(open) => !open && !upgradeDialog?.busy && setUpgradeDialog(null)}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>远程平滑升级「{upgradeDialog?.client.name}」</DialogTitle>
          </DialogHeader>
          {upgradeDialog && (
            <div className="space-y-4 text-sm">
              <p className="text-xs text-muted-foreground">
                客户端将在现有隧道持续运行期间后台下载新包、校验 SHA-256 并执行自检，校验通过后自动释放连接并原地切换重启（闪断通常 &lt; 1 秒）。
              </p>
              <div className="space-y-1.5">
                <Label>目标版本标签（默认拉取最新 Release）</Label>
                <Input
                  value={upgradeDialog.version}
                  disabled={upgradeDialog.busy}
                  onChange={(e) =>
                    setUpgradeDialog({ ...upgradeDialog, version: e.target.value })
                  }
                  placeholder="latest 或 v0.3.0"
                />
                {latestRelease?.version && (
                  <p className="text-xs text-muted-foreground">
                    当前版本：{upgradeDialog.client.version || '未知'} · 最新版本：{latestRelease.version}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label>自定义下载地址（可选，如内网镜像）</Label>
                <Input
                  value={upgradeDialog.download_url}
                  disabled={upgradeDialog.busy}
                  onChange={(e) =>
                    setUpgradeDialog({ ...upgradeDialog, download_url: e.target.value })
                  }
                  placeholder="留空则从 GitHub Release 下载"
                />
              </div>
              {upgradeDialog.download_url.trim() !== '' && (
                <div className="space-y-1.5">
                  <Label>SHA-256 校验值（自定义下载地址必填）</Label>
                  <Input
                    value={upgradeDialog.sha256}
                    disabled={upgradeDialog.busy}
                    onChange={(e) =>
                      setUpgradeDialog({ ...upgradeDialog, sha256: e.target.value })
                    }
                    className="font-mono text-xs"
                    placeholder="64 位十六进制 SHA-256"
                  />
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={Boolean(upgradeDialog?.busy)}
              onClick={() => setUpgradeDialog(null)}
            >
              取消
            </Button>
            <Button loading={Boolean(upgradeDialog?.busy)} onClick={() => void submitUpgrade()}>
              开始平滑升级
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Tunnel editor dialog */}
      <Dialog open={Boolean(tunnelEditor)} onOpenChange={(open) => !open && setTunnelEditor(null)}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{tunnelEditor?.id ? '编辑 FRP 隧道' : '新建 FRP 隧道'}</DialogTitle>
          </DialogHeader>
          {tunnelEditor && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label>目标 FRPS 节点</Label>
                  <select
                    className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                    value={tunnelEditor.node_id}
                    onChange={(e) => {
                      const nextNodeId = e.target.value
                      const nextNode = nodeByID.get(nextNodeId)
                      const nextType = isTypeAllowedOnNode(tunnelEditor.type, nextNode)
                        ? tunnelEditor.type
                        : 'tcp'
                      const nextSubdomain = nextNode?.subdomain_host ? tunnelEditor.subdomain : ''
                      setTunnelEditor({
                        ...tunnelEditor,
                        node_id: nextNodeId,
                        type: nextType,
                        subdomain: nextSubdomain,
                      })
                    }}
                  >
                    {enabledFRPNodes.map((n) => (
                      <option key={n.node_id} value={n.node_id}>
                        {n.node_name} ({n.server_addr}:{n.bind_port})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label>所属客户端</Label>
                  <select
                    className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                    value={tunnelEditor.client_id}
                    onChange={(e) =>
                      setTunnelEditor({ ...tunnelEditor, client_id: e.target.value })
                    }
                  >
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label>隧道名称</Label>
                  <Input
                    value={tunnelEditor.name}
                    onChange={(e) => setTunnelEditor({ ...tunnelEditor, name: e.target.value })}
                    placeholder="例如 ssh-home"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>协议类型</Label>
                  <select
                    className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                    value={tunnelEditor.type}
                    onChange={(e) => setTunnelEditor({ ...tunnelEditor, type: e.target.value })}
                  >
                    {PROXY_TYPES.map((pt) => {
                      const reason = disabledReasonForType(pt, selectedTunnelNode)
                      return (
                        <option key={pt} value={pt} disabled={Boolean(reason)}>
                          {pt.toUpperCase()}
                          {reason ? `（已禁用：${reason}）` : ''}
                        </option>
                      )
                    })}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label>本地 IP</Label>
                  <Input
                    value={tunnelEditor.local_ip}
                    onChange={(e) =>
                      setTunnelEditor({ ...tunnelEditor, local_ip: e.target.value })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>本地端口</Label>
                  <Input
                    type="number"
                    value={tunnelEditor.local_port}
                    onChange={(e) =>
                      setTunnelEditor({ ...tunnelEditor, local_port: Number(e.target.value) })
                    }
                  />
                </div>

                {(tunnelEditor.type === 'tcp' || tunnelEditor.type === 'udp') && (
                  <div className="space-y-1.5">
                    <Label>远端端口 (remote_port)</Label>
                    <Input
                      type="number"
                      value={tunnelEditor.remote_port}
                      onChange={(e) =>
                        setTunnelEditor({ ...tunnelEditor, remote_port: Number(e.target.value) })
                      }
                    />
                  </div>
                )}

                {(tunnelEditor.type === 'http' ||
                  tunnelEditor.type === 'https' ||
                  tunnelEditor.type === 'tcpmux') && (
                  <>
                    <div className="space-y-1.5">
                      <Label>自定义域名（逗号分隔）</Label>
                      <Input
                        value={tunnelEditor.domainsText}
                        onChange={(e) =>
                          setTunnelEditor({ ...tunnelEditor, domainsText: e.target.value })
                        }
                        placeholder="app.example.com"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>
                        子域名 (subdomain
                        {selectedTunnelNode?.subdomain_host
                          ? ` · .${selectedTunnelNode.subdomain_host}`
                          : ' · 节点未配置已禁用'}
                        )
                      </Label>
                      <Input
                        value={tunnelEditor.subdomain}
                        disabled={!selectedTunnelNode?.subdomain_host}
                        placeholder={
                          selectedTunnelNode?.subdomain_host
                            ? `例如 app（将访问 app.${selectedTunnelNode.subdomain_host}）`
                            : '请先在节点 FRPS 高级设置配置 subdomain_host'
                        }
                        onChange={(e) =>
                          setTunnelEditor({ ...tunnelEditor, subdomain: e.target.value })
                        }
                      />
                    </div>
                  </>
                )}

                {tunnelEditor.type === 'http' && (
                  <>
                    <div className="space-y-1.5">
                      <Label>Locations（逗号分隔，可选）</Label>
                      <Input
                        value={tunnelEditor.locationsText}
                        onChange={(e) =>
                          setTunnelEditor({ ...tunnelEditor, locationsText: e.target.value })
                        }
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Host Header 重写</Label>
                      <Input
                        value={tunnelEditor.host_header_rewrite}
                        onChange={(e) =>
                          setTunnelEditor({ ...tunnelEditor, host_header_rewrite: e.target.value })
                        }
                      />
                    </div>
                  </>
                )}

                {(tunnelEditor.type === 'http' || tunnelEditor.type === 'tcpmux') && (
                  <>
                    <div className="space-y-1.5">
                      <Label>HTTP Basic 用户名（可选）</Label>
                      <Input
                        value={tunnelEditor.http_user}
                        onChange={(e) =>
                          setTunnelEditor({ ...tunnelEditor, http_user: e.target.value })
                        }
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>HTTP Basic 密码（可选）</Label>
                      <Input
                        value={tunnelEditor.http_password}
                        onChange={(e) =>
                          setTunnelEditor({ ...tunnelEditor, http_password: e.target.value })
                        }
                      />
                    </div>
                  </>
                )}

                {(tunnelEditor.type === 'stcp' ||
                  tunnelEditor.type === 'xtcp' ||
                  tunnelEditor.type === 'sudp') && (
                  <>
                    <div className="space-y-1.5">
                      <Label>密钥 (secret_key)</Label>
                      <Input
                        value={tunnelEditor.secret_key}
                        onChange={(e) =>
                          setTunnelEditor({ ...tunnelEditor, secret_key: e.target.value })
                        }
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>允许访问的用户（逗号分隔）</Label>
                      <Input
                        value={tunnelEditor.allowUsersText}
                        onChange={(e) =>
                          setTunnelEditor({ ...tunnelEditor, allowUsersText: e.target.value })
                        }
                        placeholder="*"
                      />
                    </div>
                  </>
                )}

                <div className="space-y-1.5">
                  <Label>带宽限速（如 10MB，可选）</Label>
                  <Input
                    value={tunnelEditor.bandwidth_limit}
                    onChange={(e) =>
                      setTunnelEditor({ ...tunnelEditor, bandwidth_limit: e.target.value })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Proxy Protocol</Label>
                  <select
                    className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                    value={tunnelEditor.proxy_protocol_version}
                    onChange={(e) =>
                      setTunnelEditor({ ...tunnelEditor, proxy_protocol_version: e.target.value })
                    }
                  >
                    <option value="">关闭</option>
                    <option value="v1">v1</option>
                    <option value="v2">v2</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-6 pt-1 text-sm">
                <label className="inline-flex items-center gap-2">
                  <Switch
                    checked={tunnelEditor.use_encryption}
                    onCheckedChange={(checked) =>
                      setTunnelEditor({ ...tunnelEditor, use_encryption: checked })
                    }
                  />
                  启用加密
                </label>
                <label className="inline-flex items-center gap-2">
                  <Switch
                    checked={tunnelEditor.use_compression}
                    onCheckedChange={(checked) =>
                      setTunnelEditor({ ...tunnelEditor, use_compression: checked })
                    }
                  />
                  启用压缩
                </label>
                <label className="inline-flex items-center gap-2">
                  <Switch
                    checked={tunnelEditor.enabled}
                    onCheckedChange={(checked) =>
                      setTunnelEditor({ ...tunnelEditor, enabled: checked })
                    }
                  />
                  启用隧道
                </label>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setTunnelEditor(null)}>
              取消
            </Button>
            <Button onClick={() => void saveTunnel()} loading={tunnelSaving}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmModal
        open={Boolean(deleteClientTarget)}
        title="删除 FRP 客户端"
        description={`确定删除客户端「${deleteClientTarget?.name ?? ''}」吗？其下关联的所有隧道也将一并删除。`}
        confirmText="删除"
        variant="destructive"
        onConfirm={() => void confirmDeleteClient()}
        onCancel={() => setDeleteClientTarget(null)}
      />

      <ConfirmModal
        open={Boolean(deleteTunnelTarget)}
        title="删除 FRP 隧道"
        description={`确定删除隧道「${deleteTunnelTarget?.name ?? ''}」吗？在线客户端将自动卸载该代理。`}
        confirmText="删除"
        variant="destructive"
        onConfirm={() => void confirmDeleteTunnel()}
        onCancel={() => setDeleteTunnelTarget(null)}
      />
    </div>
  )
}
