import { useEffect, useState } from 'react'
import { Button, Card, Chip, Drawer, Link, Skeleton } from '@heroui/react'
import { Xmark } from '@gravity-ui/icons'
import { listTasks, type Node, type Task } from '../../api/client'
import { IconAction, LoadError, StatusChip, errorText, relativeTime, type StatusTone } from '../../components/common'
import { formatTime, taskKindLabel, taskStatusLabel } from '../../lib/nodeDisplay'

export function taskSummaryTone(task: Task): StatusTone {
  const results = task.results ?? []
  const ok = results.filter((r) => r.ok).length
  if (results.length > 0 && ok === results.length) return 'success'
  if (ok > 0 || task.status === 'partial') return 'warning'
  if (task.status === 'pending' || task.status === 'running') return 'default'
  return 'danger'
}

function ResultList({ task, names }: { task: Task; names: Map<string, string> }) {
  const results = [...(task.results ?? [])].sort((a, b) => Number(a.ok) - Number(b.ok))
  return (
    <ul className="flex flex-col divide-y divide-separator">
      {results.map((r) => (
        <li key={r.node_id} className="flex items-start gap-3 py-2 first:pt-0 last:pb-0">
          <StatusChip tone={r.ok ? 'success' : 'danger'}>{r.ok ? '成功' : '失败'}</StatusChip>
          <div className="min-w-0 flex-1">
            <Link href={`/nodes/${r.node_id}`} className="text-sm font-medium">
              {names.get(r.node_id) ?? r.node_id.slice(0, 8)}
            </Link>
            {r.message && (
              <p className="break-all font-mono text-xs text-muted" title={r.message}>
                {r.message}
              </p>
            )}
          </div>
        </li>
      ))}
    </ul>
  )
}

function okCount(task: Task) {
  const results = task.results ?? []
  return `${results.filter((r) => r.ok).length}/${results.length}`
}

/** Result of the last batch or row operation, dismissible. */
export function LastTaskCard({ task, names, onClose }: { task: Task; names: Map<string, string>; onClose: () => void }) {
  return (
    <Card>
      <Card.Header className="flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Card.Title>{taskKindLabel(task.type)}</Card.Title>
          <StatusChip tone={taskSummaryTone(task)}>{okCount(task)} 成功</StatusChip>
        </div>
        <IconAction icon={Xmark} label="关闭" onPress={onClose} />
      </Card.Header>
      <Card.Content>
        <ResultList task={task} names={names} />
      </Card.Content>
    </Card>
  )
}

/** Recent task history in a side drawer. */
export function TasksDrawer({ isOpen, onClose, nodes }: { isOpen: boolean; onClose: () => void; nodes: Node[] }) {
  const [tasks, setTasks] = useState<Task[] | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const names = new Map(nodes.map((n) => [n.id, n.name]))

  async function load() {
    setError('')
    try {
      const list = await listTasks()
      setTasks([...(list ?? [])].sort((a, b) => b.created_at_unix - a.created_at_unix).slice(0, 50))
    } catch (err) {
      setError(errorText(err, '任务记录加载失败'))
    }
  }

  useEffect(() => {
    if (!isOpen) return
    setTasks(null)
    setOpen(null)
    void load()
  }, [isOpen])

  return (
    <Drawer.Backdrop isOpen={isOpen} onOpenChange={(next) => !next && onClose()}>
      <Drawer.Content placement="right">
        <Drawer.Dialog>
          <Drawer.CloseTrigger />
          <Drawer.Header>
            <Drawer.Heading>任务记录</Drawer.Heading>
          </Drawer.Header>
          <Drawer.Body className="flex flex-col gap-3">
            <LoadError message={error} onRetry={() => void load()} />
            {!tasks && !error && <Skeleton className="h-24 rounded-lg" />}
            {tasks && tasks.length === 0 && <span className="py-6 text-center text-sm text-muted">还没有任务</span>}
            {tasks?.map((task) => (
              <Card key={task.id} variant="secondary">
                <Card.Content className="gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{taskKindLabel(task.type)}</span>
                      <Chip size="sm" variant="soft" color={taskSummaryTone(task)}>
                        {taskStatusLabel(task.status)} · {okCount(task)}
                      </Chip>
                    </div>
                    <span className="text-xs text-muted" title={formatTime(task.created_at_unix)}>
                      {relativeTime(task.created_at_unix)}
                    </span>
                  </div>
                  {open === task.id ? (
                    <ResultList task={task} names={names} />
                  ) : (
                    <Button size="sm" variant="ghost" className="self-start" onPress={() => setOpen(task.id)}>
                      查看 {task.results?.length ?? 0} 个节点结果
                    </Button>
                  )}
                </Card.Content>
              </Card>
            ))}
          </Drawer.Body>
        </Drawer.Dialog>
      </Drawer.Content>
    </Drawer.Backdrop>
  )
}
