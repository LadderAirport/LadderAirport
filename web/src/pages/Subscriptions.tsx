import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Button, Chip, EmptyState, Skeleton, Tabs, toast } from '@heroui/react'
import { ArrowsRotateRight, BroadcastSignal, Globe, Plus } from '@gravity-ui/icons'
import {
  createExternalSource,
  createSubscription,
  deleteExternalSource,
  deleteSubscription,
  disableSubscription,
  enableSubscription,
  getSettings,
  listAllNodeInbounds,
  listExternalSources,
  listProxyChains,
  listProxyUsers,
  listRoutePlans,
  listSubscriptions,
  previewExternalSource,
  refreshExternalSource,
  rotateSubscriptionToken,
  updateExternalSource,
  updateSubscription,
  type ExternalSource,
  type NodeInboundOption,
  type ProxyChain,
  type ProxyUser,
  type RoutePlan,
  type Subscription,
} from '../api/client'
import { IconAction, LoadError, PageHeader, errorText } from '../components/common'
import { confirm } from '../components/confirm'
import { SubscriptionCard, type SubscriptionAction } from './subscriptions/SubscriptionCard'
import { SourceCard, type SourceAction } from './subscriptions/SourceCard'
import { SubscriptionEditor } from './subscriptions/SubscriptionEditor'
import { SourceEditor } from './subscriptions/SourceEditor'
import {
  QRModal,
  RotatedLinkModal,
  SourcePreviewModal,
  SubscriptionPreviewModal,
  type SourcePreview,
} from './subscriptions/dialogs'
import {
  EMPTY_SOURCE_EDITOR,
  buildSourceBody,
  buildSubscriptionBody,
  emptySubEditor,
  fullSubscriptionUrl,
  sourceEditorFromSource,
  subEditorFromSubscription,
  type SourceEditorState,
  type SubscriptionEditorState,
} from './subscriptions/types'

type Tab = 'subscriptions' | 'sources'

export default function SubscriptionsPage() {
  const [params, setParams] = useSearchParams()
  const tab: Tab = params.get('tab') === 'sources' ? 'sources' : 'subscriptions'

  const [subscriptions, setSubscriptions] = useState<Subscription[]>([])
  const [sources, setSources] = useState<ExternalSource[]>([])
  const [options, setOptions] = useState<NodeInboundOption[]>([])
  const [chains, setChains] = useState<ProxyChain[]>([])
  const [routePlans, setRoutePlans] = useState<RoutePlan[]>([])
  const [users, setUsers] = useState<ProxyUser[]>([])
  const [publicBase, setPublicBase] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')

  // Per-entity operations ("sub:<id>", "src:<id>") and the editor save are guarded
  // against double submission; any started operation invalidates in-flight loads.
  const [pending, setPending] = useState<Set<string>>(new Set())
  const pendingRef = useRef<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const loadVersion = useRef(0)

  const [subEditor, setSubEditor] = useState<SubscriptionEditorState>(emptySubEditor)
  const [sourceEditor, setSourceEditor] = useState<SourceEditorState>(EMPTY_SOURCE_EDITOR)
  const [editorError, setEditorError] = useState('')
  const [qr, setQr] = useState<{ name: string; url: string } | null>(null)
  const [rotated, setRotated] = useState<{ name: string; url: string } | null>(null)
  const [preview, setPreview] = useState<Subscription | null>(null)
  const [sourcePreview, setSourcePreview] = useState<SourcePreview | null>(null)

  const load = useCallback(async () => {
    if (savingRef.current || pendingRef.current.size > 0) return
    const version = ++loadVersion.current
    setLoading(true)
    setLoadError('')
    const results = await Promise.allSettled([
      listSubscriptions(),
      listExternalSources(),
      listAllNodeInbounds(),
      listProxyChains(),
      listRoutePlans(),
      listProxyUsers(),
    ])
    if (version !== loadVersion.current) return
    const errors: string[] = []
    const take = <T,>(r: PromiseSettledResult<T>, set: (v: T) => void, label: string) => {
      if (r.status === 'fulfilled') set(r.value)
      else errors.push(errorText(r.reason, `${label}加载失败`))
    }
    take(results[0], (v) => setSubscriptions(v ?? []), '订阅')
    take(results[1], (v) => setSources(v ?? []), '外部源')
    take(results[2], (v) => setOptions(v ?? []), '节点入站')
    take(results[3], (v) => setChains(v ?? []), '代理链')
    take(results[4], (v) => setRoutePlans(v ?? []), '路由规则')
    take(results[5], (v) => setUsers(v ?? []), '用户')
    setLoadError(errors.join('；'))
    setLoading(false)
    setLoaded(true)
  }, [])

  useEffect(() => {
    void load()
    getSettings()
      .then((s) => setPublicBase((s.public_base_url || '').replace(/\/+$/, '')))
      .catch(() => undefined)
  }, [load])

  function begin(key: string): boolean {
    if (pendingRef.current.has(key)) return false
    pendingRef.current = new Set(pendingRef.current).add(key)
    setPending(pendingRef.current)
    loadVersion.current += 1
    setLoading(false)
    return true
  }

  function end(key: string) {
    const next = new Set(pendingRef.current)
    next.delete(key)
    pendingRef.current = next
    setPending(next)
  }

  function beginSaving(): boolean {
    if (savingRef.current) return false
    savingRef.current = true
    loadVersion.current += 1
    setLoading(false)
    setSaving(true)
    return true
  }

  function endSaving() {
    savingRef.current = false
    setSaving(false)
  }

  const urlOf = useCallback((sub: Subscription) => fullSubscriptionUrl(sub.url, publicBase), [publicBase])

  /* ---------- subscriptions ---------- */

  function openCreateSubscription() {
    setEditorError('')
    setSubEditor({ ...emptySubEditor(), open: true })
  }

  function closeSubscriptionEditor() {
    if (!savingRef.current) setSubEditor(emptySubEditor())
  }

  async function saveSubscription() {
    if (savingRef.current) return
    let body
    try {
      body = buildSubscriptionBody(subEditor)
    } catch (err) {
      setEditorError(errorText(err, '订阅配置不完整'))
      return
    }
    if (!beginSaving()) return
    setEditorError('')
    const id = subEditor.id
    try {
      const saved = id ? await updateSubscription(id, body) : await createSubscription(body)
      setSubscriptions((current) => (id ? current.map((item) => (item.id === saved.id ? saved : item)) : [...current, saved]))
      toast.success(id ? '订阅已保存' : '订阅已创建')
      setSubEditor(emptySubEditor())
    } catch (err) {
      setEditorError(errorText(err, '保存订阅失败'))
    } finally {
      endSaving()
    }
  }

  async function toggleSubscription(sub: Subscription, enabled: boolean) {
    const key = `sub:${sub.id}`
    if (!begin(key)) return
    try {
      const updated = await updateSubscription(sub.id, { enabled })
      setSubscriptions((current) => current.map((item) => (item.id === updated.id ? updated : item)))
      toast.success(updated.enabled ? '已开启分发' : '已关闭分发')
    } catch (err) {
      toast.danger(errorText(err, '切换分发失败'))
    } finally {
      end(key)
    }
  }

  async function suspendSubscription(sub: Subscription) {
    const resume = sub.disabled
    if (
      !resume &&
      !(await confirm({ title: `停用「${sub.name}」的链接？`, body: '公开链接将返回 404，配置保留，可随时恢复。', action: '停用链接', danger: true }))
    )
      return
    const key = `sub:${sub.id}`
    if (!begin(key)) return
    try {
      if (resume) await enableSubscription(sub.id)
      else await disableSubscription(sub.id)
      const latest = await listSubscriptions().catch(() => null)
      setSubscriptions(
        latest ?? ((current) => current.map((item) => (item.id === sub.id ? { ...item, disabled: !resume } : item))),
      )
      toast.success(resume ? '链接已恢复' : '链接已停用')
    } catch (err) {
      toast.danger(errorText(err, resume ? '恢复链接失败' : '停用链接失败'))
    } finally {
      end(key)
    }
  }

  async function rotateSubscription(sub: Subscription) {
    if (!(await confirm({ title: `重置「${sub.name}」的链接？`, body: '旧链接立即失效，所有客户端都要换成新链接。', action: '重置链接' })))
      return
    const key = `sub:${sub.id}`
    if (!begin(key)) return
    try {
      const res = await rotateSubscriptionToken(sub.id)
      // Reload to pick up the server-issued URL; fall back to /sub/{token}.
      const latest = await listSubscriptions().catch(() => null)
      if (latest) setSubscriptions(latest)
      const path = latest?.find((item) => item.id === sub.id)?.url || `/sub/${res.token}`
      setRotated({ name: sub.name, url: fullSubscriptionUrl(path, publicBase) })
      toast.success('链接已重置')
    } catch (err) {
      toast.danger(errorText(err, '重置链接失败'))
    } finally {
      end(key)
    }
  }

  async function removeSubscription(sub: Subscription) {
    if (!(await confirm({ title: `删除订阅「${sub.name}」？`, body: '链接立即失效，无法撤销。', action: '删除订阅', danger: true })))
      return
    const key = `sub:${sub.id}`
    if (!begin(key)) return
    try {
      await deleteSubscription(sub.id)
      setSubscriptions((current) => current.filter((item) => item.id !== sub.id))
      toast.success('订阅已删除')
    } catch (err) {
      toast.danger(errorText(err, '删除订阅失败'))
    } finally {
      end(key)
    }
  }

  function onSubscriptionAction(sub: Subscription, action: SubscriptionAction) {
    switch (action) {
      case 'qr':
        setQr({ name: sub.name, url: urlOf(sub) })
        break
      case 'preview':
        setPreview(sub)
        break
      case 'edit':
        setEditorError('')
        setSubEditor(subEditorFromSubscription(sub, options))
        break
      case 'rotate':
        void rotateSubscription(sub)
        break
      case 'suspend':
        void suspendSubscription(sub)
        break
      case 'delete':
        void removeSubscription(sub)
        break
    }
  }

  /* ---------- external sources ---------- */

  function openCreateSource() {
    setEditorError('')
    setSourceEditor({ ...EMPTY_SOURCE_EDITOR, open: true })
  }

  function closeSourceEditor() {
    if (!savingRef.current) setSourceEditor(EMPTY_SOURCE_EDITOR)
  }

  async function saveSource() {
    if (savingRef.current) return
    let body
    try {
      body = buildSourceBody(sourceEditor)
    } catch (err) {
      setEditorError(errorText(err, '外部源配置不完整'))
      return
    }
    if (!beginSaving()) return
    setEditorError('')
    const id = sourceEditor.id
    try {
      const saved = id ? await updateExternalSource(id, body) : await createExternalSource(body)
      setSources((current) => (id ? current.map((item) => (item.id === saved.id ? saved : item)) : [...current, saved]))
      toast.success(id ? '外部源已保存' : '外部源已添加')
      setSourceEditor(EMPTY_SOURCE_EDITOR)
    } catch (err) {
      setEditorError(errorText(err, '保存外部源失败'))
    } finally {
      endSaving()
    }
  }

  async function onSourceAction(src: ExternalSource, action: SourceAction) {
    if (action === 'edit') {
      setEditorError('')
      setSourceEditor(sourceEditorFromSource(src))
      return
    }
    if (
      action === 'delete' &&
      !(await confirm({ title: `删除外部源「${src.name}」？`, body: '引用它的订阅将不再包含这些节点。', action: '删除外部源', danger: true }))
    )
      return
    const key = `src:${src.id}`
    if (!begin(key)) return
    try {
      if (action === 'refresh') {
        const updated = await refreshExternalSource(src.id)
        setSources((current) => current.map((item) => (item.id === updated.id ? updated : item)))
        if (updated.last_error) toast.danger(`「${src.name}」抓取失败：${updated.last_error}`)
        else toast.success(`「${src.name}」已刷新，${updated.cached_proxy_count} 个节点`)
      } else if (action === 'preview') {
        const res = await previewExternalSource(src.id)
        setSourcePreview({ name: src.name, count: res.count, names: res.names ?? [], warnings: res.warnings })
      } else if (action === 'delete') {
        await deleteExternalSource(src.id)
        setSources((current) => current.filter((item) => item.id !== src.id))
        toast.success('外部源已删除')
      }
    } catch (err) {
      const label = action === 'refresh' ? '刷新外部源失败' : action === 'preview' ? '读取节点失败' : '删除外部源失败'
      toast.danger(errorText(err, label))
    } finally {
      end(key)
    }
  }

  const lookups = useMemo(() => ({ chains, sources, users, routePlans }), [chains, sources, users, routePlans])
  const busy = saving || pending.size > 0

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="订阅"
        actions={
          <>
            <IconAction
              icon={ArrowsRotateRight}
              label="重新加载"
              variant="secondary"
              size="md"
              isPending={loading}
              isDisabled={busy}
              onPress={() => void load()}
            />
            <Button onPress={tab === 'sources' ? openCreateSource : openCreateSubscription}>
              <Plus />
              {tab === 'sources' ? '添加外部源' : '新建订阅'}
            </Button>
          </>
        }
      />
      <LoadError message={loadError} onRetry={() => void load()} />

      <Tabs
        selectedKey={tab}
        onSelectionChange={(key) => setParams(key === 'sources' ? { tab: 'sources' } : {}, { replace: true })}
      >
        <Tabs.ListContainer>
          <Tabs.List aria-label="订阅分区">
            <Tabs.Tab id="subscriptions">
              <span className="flex items-center gap-2">
                订阅
                <Chip size="sm">{subscriptions.length}</Chip>
              </span>
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="sources">
              <span className="flex items-center gap-2">
                外部源
                <Chip size="sm">{sources.length}</Chip>
              </span>
              <Tabs.Indicator />
            </Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>

        <Tabs.Panel id="subscriptions" className="pt-5">
          {!loaded ? (
            <CardSkeletons />
          ) : subscriptions.length === 0 ? (
            <Empty icon={BroadcastSignal} text="还没有订阅" action="新建订阅" onAction={openCreateSubscription} />
          ) : (
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {subscriptions.map((sub) => (
                <SubscriptionCard
                  key={sub.id}
                  sub={sub}
                  url={urlOf(sub)}
                  lookups={lookups}
                  pending={pending.has(`sub:${sub.id}`) || saving}
                  onToggle={(enabled) => void toggleSubscription(sub, enabled)}
                  onAction={(action) => onSubscriptionAction(sub, action)}
                />
              ))}
            </div>
          )}
        </Tabs.Panel>

        <Tabs.Panel id="sources" className="pt-5">
          {!loaded ? (
            <CardSkeletons />
          ) : sources.length === 0 ? (
            <Empty icon={Globe} text="还没有外部源" action="添加外部源" onAction={openCreateSource} />
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
              {sources.map((src) => (
                <SourceCard
                  key={src.id}
                  src={src}
                  pending={pending.has(`src:${src.id}`)}
                  onAction={(action) => void onSourceAction(src, action)}
                />
              ))}
            </div>
          )}
        </Tabs.Panel>
      </Tabs>

      <SubscriptionEditor
        editor={subEditor}
        setEditor={setSubEditor}
        error={editorError}
        saving={saving}
        options={options}
        chains={chains}
        sources={sources}
        routePlans={routePlans}
        users={users}
        onClose={closeSubscriptionEditor}
        onSave={() => void saveSubscription()}
      />
      <SourceEditor
        editor={sourceEditor}
        setEditor={setSourceEditor}
        error={editorError}
        saving={saving}
        onClose={closeSourceEditor}
        onSave={() => void saveSource()}
      />
      <QRModal target={qr} onClose={() => setQr(null)} />
      <RotatedLinkModal target={rotated} onClose={() => setRotated(null)} />
      <SubscriptionPreviewModal target={preview} onClose={() => setPreview(null)} />
      <SourcePreviewModal target={sourcePreview} onClose={() => setSourcePreview(null)} />
    </div>
  )
}

function Empty({
  icon: Icon,
  text,
  action,
  onAction,
}: {
  icon: typeof Globe
  text: string
  action: string
  onAction: () => void
}) {
  return (
    <EmptyState className="flex flex-col items-center gap-3 py-16 text-center">
      <Icon className="size-6 text-muted" />
      <span className="text-sm text-muted">{text}</span>
      <Button size="sm" variant="secondary" onPress={onAction}>
        <Plus />
        {action}
      </Button>
    </EmptyState>
  )
}

function CardSkeletons() {
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      {[0, 1].map((i) => (
        <Skeleton key={i} className="h-64 rounded-3xl" />
      ))}
    </div>
  )
}
