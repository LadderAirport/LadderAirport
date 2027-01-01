import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  Chip,
  EmptyState,
  SearchField,
  Surface,
  ToggleButton,
  ToggleButtonGroup,
  toast,
} from '@heroui/react'
import { ArrowDown, Copy, Eye, Pause, Play, Terminal, TrashBin } from '@gravity-ui/icons'
import {
  previewNodeConfig,
  streamNodeLogs,
  type MetaInfo,
  type Node,
  type NodeLogLine,
  type NodeLogSource,
} from '../../../api/client'
import { CopyField, IconAction, errorText } from '../../../components/common'
import { copyText } from '../../../lib/clipboard'
import { linuxReleaseUpgradeAllowed } from '../../../lib/nodeDisplay'
import { Section } from './shared'

type LogLine = NodeLogLine & { id: number }
type LevelFilter = 'all' | 'warn' | 'error'
type SourceFilter = 'all' | NodeLogSource

/** Lines kept in the browser; the agent keeps its own larger ring buffer. */
const MAX_LINES = 2000
const TAIL_LINES = 1000

function severity(level: string): 0 | 1 | 2 {
  const l = level.toLowerCase()
  if (l.startsWith('err') || l === 'fatal' || l === 'panic') return 2
  if (l.startsWith('warn')) return 1
  return 0
}

const LEVEL_TEXT = ['', 'text-warning', 'text-danger'] as const

/**
 * sing-box lines read "[connection-id elapsed] module/type[tag]: message".
 * Split off the connection prefix and module so the message stands out.
 */
function splitProxyMessage(message: string): { conn?: string; module?: string; text: string } {
  const m = /^(\[\d+ [^\]]+\] )?([a-z-]+(?:\/[\w-]+)?(?:\[[^\]]*\])?: )?([\s\S]*)$/.exec(message)
  if (!m) return { text: message }
  return { conn: m[1]?.trim(), module: m[2]?.replace(/: $/, ''), text: m[3] }
}

export function OpsTab({ node, meta }: { node: Node; meta: MetaInfo | null }) {
  return (
    <div className="flex flex-col gap-6">
      <LogStream nodeId={node.id} />
      <ConfigPreview nodeId={node.id} />
      {meta && (
        <Section title="命令">
          {linuxReleaseUpgradeAllowed(node.client_type) && meta.agent_upgrade_command && (
            <CopyField label="升级 Agent" value={meta.agent_upgrade_command} />
          )}
          {meta.agent_uninstall_command && <CopyField label="卸载 Agent" value={meta.agent_uninstall_command} />}
        </Section>
      )}
    </div>
  )
}

function LogStream({ nodeId }: { nodeId: string }) {
  const [lines, setLines] = useState<LogLine[]>([])
  const [streaming, setStreaming] = useState(false)
  const [follow, setFollow] = useState(true)
  const [level, setLevel] = useState<LevelFilter>('all')
  const [source, setSource] = useState<SourceFilter>('all')
  const [query, setQuery] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)
  const viewRef = useRef<HTMLDivElement | null>(null)

  const start = useCallback(async () => {
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    setLines([])
    setFollow(true)
    setStreaming(true)
    try {
      await streamNodeLogs(nodeId, {
        tail: TAIL_LINES,
        signal: ac.signal,
        onLine: (line) => {
          const entry = { ...line, id: ++seqRef.current }
          setLines((prev) => {
            const next = [...prev, entry]
            return next.length > MAX_LINES + 200 ? next.slice(next.length - MAX_LINES) : next
          })
        },
      })
    } catch (err) {
      if (!ac.signal.aborted && (err as Error)?.name !== 'AbortError') toast.danger(errorText(err, '日志流连接失败'))
    } finally {
      if (abortRef.current === ac) {
        abortRef.current = null
        setStreaming(false)
      }
    }
  }, [nodeId])

  // Connect as soon as the tab opens; the stream ends when it closes.
  useEffect(() => {
    void start()
    return () => abortRef.current?.abort()
  }, [start])

  function stop() {
    abortRef.current?.abort()
    abortRef.current = null
    setStreaming(false)
  }

  const counts = useMemo(() => {
    let warn = 0
    let error = 0
    for (const l of lines) {
      const s = severity(l.level)
      if (s === 2) error++
      else if (s === 1) warn++
    }
    return { warn, error }
  }, [lines])

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const min = level === 'error' ? 2 : level === 'warn' ? 1 : 0
    return lines.filter(
      (l) =>
        severity(l.level) >= min &&
        (source === 'all' || l.source === source) &&
        (!needle || l.message.toLowerCase().includes(needle)),
    )
  }, [lines, level, source, query])

  useEffect(() => {
    if (follow && viewRef.current) viewRef.current.scrollTop = viewRef.current.scrollHeight
  }, [visible, follow])

  function copyVisible() {
    const text = visible
      .map((l) => `${new Date(l.ts).toLocaleString()} ${l.level.toUpperCase()} [${l.source}] ${l.message}`)
      .join('\n')
    copyText(text).then(
      () => toast.success(`已复制 ${visible.length} 行`),
      () => toast.danger('复制失败'),
    )
  }

  return (
    <Section
      title="日志"
      actions={
        <>
          <IconAction icon={Copy} label="复制当前结果" isDisabled={visible.length === 0} onPress={copyVisible} />
          <IconAction icon={TrashBin} label="清空" isDisabled={lines.length === 0} onPress={() => setLines([])} />
          {streaming ? (
            <Button size="sm" variant="secondary" onPress={stop}>
              <Pause />
              暂停
            </Button>
          ) : (
            <Button size="sm" variant="secondary" onPress={() => void start()}>
              <Play />
              重新连接
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <ToggleButtonGroup
          aria-label="级别"
          size="sm"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[level]}
          onSelectionChange={(keys) => {
            const k = [...keys][0]
            if (k) setLevel(k as LevelFilter)
          }}
        >
          <ToggleButton id="all">全部</ToggleButton>
          <ToggleButton id="warn">
            <ToggleButtonGroup.Separator />
            警告及以上
            {counts.warn + counts.error > 0 && (
              <Chip size="sm" variant="soft" color="warning">
                {counts.warn + counts.error}
              </Chip>
            )}
          </ToggleButton>
          <ToggleButton id="error">
            <ToggleButtonGroup.Separator />
            错误
            {counts.error > 0 && (
              <Chip size="sm" variant="soft" color="danger">
                {counts.error}
              </Chip>
            )}
          </ToggleButton>
        </ToggleButtonGroup>
        <ToggleButtonGroup
          aria-label="来源"
          size="sm"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[source]}
          onSelectionChange={(keys) => {
            const k = [...keys][0]
            if (k) setSource(k as SourceFilter)
          }}
        >
          <ToggleButton id="all">全部来源</ToggleButton>
          <ToggleButton id="proxy">
            <ToggleButtonGroup.Separator />
            代理
          </ToggleButton>
          <ToggleButton id="agent">
            <ToggleButtonGroup.Separator />
            Agent
          </ToggleButton>
        </ToggleButtonGroup>
        <SearchField aria-label="搜索日志" value={query} onChange={setQuery} className="min-w-48 flex-1">
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder="IP、域名、入站名…" />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
      </div>
      <Surface variant="secondary" className="relative rounded-lg">
        <div
          ref={viewRef}
          role="log"
          aria-label="节点日志"
          tabIndex={0}
          className="h-[28rem] overflow-y-auto p-3 font-mono text-xs leading-relaxed"
          onScroll={(e) => {
            const v = e.currentTarget
            setFollow(v.scrollHeight - v.scrollTop - v.clientHeight < 24)
          }}
        >
          {visible.length === 0 ? (
            <EmptyState className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <Terminal className="size-6 text-muted" />
              <span className="text-sm text-muted">
                {lines.length > 0 ? '没有符合条件的日志' : streaming ? '等待输出' : '未连接'}
              </span>
            </EmptyState>
          ) : (
            visible.map((l) => <LogRow key={l.id} line={l} />)
          )}
        </div>
        {!follow && visible.length > 0 && (
          <Button
            size="sm"
            variant="secondary"
            className="absolute bottom-3 right-5"
            onPress={() => setFollow(true)}
          >
            <ArrowDown />
            回到最新
          </Button>
        )}
      </Surface>
    </Section>
  )
}

function LogRow({ line }: { line: LogLine }) {
  const sev = severity(line.level)
  const parts = line.source === 'proxy' ? splitProxyMessage(line.message) : { text: line.message }
  return (
    <div className={`flex gap-2 ${sev === 2 ? 'bg-danger/10' : ''}`}>
      <span className="shrink-0 text-muted tabular-nums">{new Date(line.ts).toLocaleTimeString()}</span>
      <span className={`w-10 shrink-0 uppercase ${LEVEL_TEXT[sev] || (line.level === 'debug' ? 'text-muted' : '')}`}>
        {line.level.slice(0, 4)}
      </span>
      <span className="w-10 shrink-0 text-muted">{line.source === 'proxy' ? '代理' : 'Agent'}</span>
      <span className={`min-w-0 flex-1 whitespace-pre-wrap break-all ${LEVEL_TEXT[sev]}`}>
        {parts.conn && <span className="text-muted">{parts.conn} </span>}
        {parts.module && <span className="text-muted">{parts.module}: </span>}
        {parts.text}
      </span>
    </div>
  )
}

function ConfigPreview({ nodeId }: { nodeId: string }) {
  const [text, setText] = useState('')
  const [pending, setPending] = useState(false)

  async function load() {
    setPending(true)
    try {
      const res = await previewNodeConfig(nodeId)
      setText(typeof res === 'string' ? res : JSON.stringify(res, null, 2))
    } catch (err) {
      toast.danger(errorText(err, '配置生成失败'))
    } finally {
      setPending(false)
    }
  }

  return (
    <Section
      title="sing-box 配置"
      actions={
        <>
          {text && (
            <IconAction
              icon={Copy}
              label="复制"
              onPress={() => copyText(text).then(() => toast.success('已复制'), () => toast.danger('复制失败'))}
            />
          )}
          <Button size="sm" variant="secondary" isPending={pending} onPress={() => void load()}>
            {!pending && <Eye />}
            {text ? '重新生成' : '预览'}
          </Button>
        </>
      }
    >
      {text && (
        <Surface variant="secondary" className="rounded-lg">
          <pre className="max-h-[32rem] overflow-auto p-3 font-mono text-xs leading-relaxed">{text}</pre>
        </Surface>
      )}
    </Section>
  )
}
