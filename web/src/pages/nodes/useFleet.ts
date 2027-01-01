import { useCallback, useEffect, useRef, useState } from 'react'
import { FLEET_EVENTS_URL, fleetOverview, fleetRefresh, type Node } from '../../api/client'
import { errorText } from '../../components/common'

const POLL_MS = 30_000

/**
 * Live fleet list: SSE snapshot/upsert/delete frames, with a cached-overview
 * poll while the stream is down. A version counter keeps a slow cached
 * response from overwriting a newer live frame.
 */
export function useFleet() {
  const [nodes, setNodes] = useState<Node[] | null>(null)
  const [error, setError] = useState('')
  const [live, setLive] = useState(false)
  const version = useRef(0)
  const refreshing = useRef<Promise<void> | null>(null)

  const reload = useCallback(async () => {
    const started = ++version.current
    try {
      const data = await fleetOverview()
      if (started === version.current) {
        setNodes(data.nodes ?? [])
        setError('')
      }
    } catch (err) {
      if (started === version.current) setError(errorText(err, '节点列表加载失败'))
    }
  }, [])

  /** Probe every node. Concurrent calls share one request. */
  const probeAll = useCallback(async () => {
    if (refreshing.current) return refreshing.current
    const run = (async () => {
      const data = await fleetRefresh()
      version.current++
      setNodes(data.nodes ?? [])
      setError('')
    })()
    refreshing.current = run
    try {
      await run
    } finally {
      refreshing.current = null
    }
  }, [])

  const removeLocal = useCallback((id: string) => {
    version.current++
    setNodes((prev) => prev?.filter((n) => n.id !== id) ?? prev)
  }, [])

  useEffect(() => {
    if (typeof EventSource === 'undefined') {
      void reload()
      const timer = window.setInterval(() => void reload(), POLL_MS)
      return () => window.clearInterval(timer)
    }
    let closed = false
    let poll: number | undefined
    const stopPoll = () => {
      if (poll !== undefined) window.clearInterval(poll)
      poll = undefined
    }
    const es = new EventSource(FLEET_EVENTS_URL, { withCredentials: true })
    const frame = <T,>(handler: (data: T) => void) => (event: Event) => {
      if (closed) return
      try {
        handler(JSON.parse((event as MessageEvent<string>).data) as T)
      } catch {
        return
      }
      version.current++
      setError('')
      setLive(true)
      stopPoll()
    }
    es.onopen = () => !closed && setLive(true)
    es.addEventListener(
      'snapshot',
      frame<{ nodes?: Node[] }>((data) => setNodes(data.nodes ?? [])),
    )
    es.addEventListener(
      'node_upsert',
      frame<{ node?: Node }>(({ node }) => {
        if (!node?.id) return
        setNodes((prev) => {
          const base = prev ?? []
          return base.some((n) => n.id === node.id) ? base.map((n) => (n.id === node.id ? node : n)) : [...base, node]
        })
      }),
    )
    es.addEventListener(
      'node_delete',
      frame<{ id?: string }>(({ id }) => {
        if (id) setNodes((prev) => prev?.filter((n) => n.id !== id) ?? prev)
      }),
    )
    es.onerror = () => {
      if (closed) return
      setLive(false)
      if (poll === undefined) {
        void reload()
        poll = window.setInterval(() => void reload(), POLL_MS)
      }
    }
    return () => {
      closed = true
      stopPoll()
      es.close()
    }
  }, [reload])

  return { nodes, error, live, reload, probeAll, removeLocal }
}

/** Host only: no scheme, port or path. Returns '' when invalid. */
export function normalizeHost(value: string): string {
  let host = value.trim()
  if (!host) return ''
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (!host || /[\s/?#@]|:\/\//.test(host)) return ''
  if (host.includes(':')) {
    const parts = host.split('%')
    if (parts.length > 2 || (parts[1] !== undefined && !/^[a-z0-9_.-]+$/i.test(parts[1]))) return ''
    try {
      new URL(`http://[${parts[0]}]/`)
    } catch {
      return ''
    }
    return host
  }
  if (host.length > 253 || !/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i.test(host)) return ''
  return host
}

export function parseLabels(value: string): string[] {
  return Array.from(new Set(value.split(/[,，\s]+/).map((v) => v.trim()).filter(Boolean)))
}
