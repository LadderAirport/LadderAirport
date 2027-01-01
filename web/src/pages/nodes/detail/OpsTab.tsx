import { useEffect, useRef, useState } from 'react'
import { Button, EmptyState, Surface, Switch, toast } from '@heroui/react'
import { Copy, Eye, Play, Stop, Terminal, TrashBin } from '@gravity-ui/icons'
import { previewNodeConfig, streamNodeLogs, type MetaInfo, type Node } from '../../../api/client'
import { CopyField, IconAction, errorText } from '../../../components/common'
import { copyText } from '../../../lib/clipboard'
import { linuxReleaseUpgradeAllowed } from '../../../lib/nodeDisplay'
import { Section } from './shared'

type LogLine = { id: number; ts: number; level: string; message: string }

const MAX_LINES = 500

function levelClass(level: string): string {
  const l = level.toLowerCase()
  if (l.startsWith('err') || l === 'fatal' || l === 'panic') return 'text-danger'
  if (l.startsWith('warn')) return 'text-warning'
  if (l === 'debug' || l === 'trace') return 'text-muted'
  return ''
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
  const abortRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)
  const viewRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  useEffect(() => {
    if (follow && viewRef.current) viewRef.current.scrollTop = viewRef.current.scrollHeight
  }, [lines, follow])

  async function start() {
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    setLines([])
    setFollow(true)
    setStreaming(true)
    try {
      await streamNodeLogs(nodeId, {
        tail: 100,
        signal: ac.signal,
        onLine: (line) => {
          const entry = { id: ++seqRef.current, ts: line.ts || Date.now(), level: line.level || 'info', message: line.message }
          setLines((prev) => {
            const next = [...prev, entry]
            return next.length > MAX_LINES + 100 ? next.slice(next.length - MAX_LINES) : next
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
  }

  function stop() {
    abortRef.current?.abort()
    abortRef.current = null
    setStreaming(false)
  }

  return (
    <Section
      title="日志"
      actions={
        <>
          <Switch size="sm" isSelected={follow} onChange={setFollow}>
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
              跟随
            </Switch.Content>
          </Switch>
          <IconAction icon={TrashBin} label="清空" isDisabled={lines.length === 0} onPress={() => setLines([])} />
          {streaming ? (
            <Button size="sm" variant="secondary" onPress={stop}>
              <Stop />
              停止
            </Button>
          ) : (
            <Button size="sm" variant="secondary" onPress={() => void start()}>
              <Play />
              开始
            </Button>
          )}
        </>
      }
    >
      <Surface variant="secondary" className="rounded-lg">
        <div
          ref={viewRef}
          role="log"
          aria-label="节点日志"
          tabIndex={0}
          className="h-80 overflow-y-auto p-3 font-mono text-xs leading-relaxed"
          onScroll={(e) => {
            const v = e.currentTarget
            setFollow(v.scrollHeight - v.scrollTop - v.clientHeight < 24)
          }}
        >
          {lines.length === 0 ? (
            <EmptyState className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <Terminal className="size-6 text-muted" />
              <span className="text-sm text-muted">{streaming ? '等待输出' : '未连接'}</span>
            </EmptyState>
          ) : (
            lines.map((l) => (
              <div key={l.id} className="whitespace-pre-wrap break-all">
                <span className="text-muted">{new Date(l.ts).toLocaleTimeString()}</span>{' '}
                <span className={`uppercase ${levelClass(l.level)}`}>{l.level.slice(0, 4)}</span>{' '}
                <span className={levelClass(l.level) === 'text-danger' ? 'text-danger' : undefined}>{l.message}</span>
              </div>
            ))
          )}
        </div>
      </Surface>
    </Section>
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
