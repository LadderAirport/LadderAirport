import { useEffect, useState } from 'react'
import { Alert, Button, Chip, Disclosure, Modal, Skeleton, Spinner, Tabs, toast } from '@heroui/react'
import { ArrowsRotateRight, Copy, QrCode as QrCodeIcon } from '@gravity-ui/icons'
import { previewSubscription, type Subscription } from '../../api/client'
import { CopyField, errorText } from '../../components/common'
import { copyText } from '../../lib/clipboard'

/** Renders a QR code for `value` as an <img>. */
export function QRImage({ value, size = 240 }: { value: string; size?: number }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let active = true
    setSrc('')
    if (!value) return
    import('qrcode')
      .then(({ default: QRCode }) => QRCode.toDataURL(value, { width: size * 2, margin: 2 }))
      .then((url) => active && setSrc(url))
      .catch(() => active && setSrc(''))
    return () => {
      active = false
    }
  }, [value, size])
  if (!src) return <Skeleton className="rounded-lg" style={{ width: size, height: size }} />
  return <img src={src} alt="订阅二维码" width={size} height={size} className="rounded-lg" />
}

export function QRModal({ target, onClose }: { target: { name: string; url: string } | null; onClose: () => void }) {
  return (
    <Modal.Backdrop isOpen={target !== null} onOpenChange={(open) => !open && onClose()}>
      <Modal.Container size="sm">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Icon>
              <QrCodeIcon className="size-5" />
            </Modal.Icon>
            <Modal.Heading>{target?.name}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col items-center gap-4">
            {target && <QRImage value={target.url} />}
            {target && <CopyField label="订阅链接" value={target.url} className="w-full" />}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

export function RotatedLinkModal({ target, onClose }: { target: { name: string; url: string } | null; onClose: () => void }) {
  return (
    <Modal.Backdrop isOpen={target !== null} onOpenChange={(open) => !open && onClose()}>
      <Modal.Container size="md">
        <Modal.Dialog>
          <Modal.Header>
            <Modal.Icon>
              <ArrowsRotateRight className="size-5" />
            </Modal.Icon>
            <Modal.Heading>新链接 · {target?.name}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col items-center gap-4">
            <Alert status="warning">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>旧链接已失效，客户端需要换成新链接</Alert.Title>
              </Alert.Content>
            </Alert>
            {target && <QRImage value={target.url} size={200} />}
            {target && <CopyField label="新订阅链接" value={target.url} className="w-full" />}
          </Modal.Body>
          <Modal.Footer>
            <Button slot="close">完成</Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

type PreviewFormat = 'v2ray' | 'clash' | 'singbox'

const PREVIEW_FORMATS: { id: PreviewFormat; label: string }[] = [
  { id: 'v2ray', label: 'V2Ray 链接' },
  { id: 'clash', label: 'Clash' },
  { id: 'singbox', label: 'sing-box' },
]

/** Fetches and shows the rendered subscription in each client format. */
export function SubscriptionPreviewModal({ target, onClose }: { target: Subscription | null; onClose: () => void }) {
  const [format, setFormat] = useState<PreviewFormat>('v2ray')
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (target) setFormat('v2ray')
  }, [target])

  useEffect(() => {
    if (!target) return
    let active = true
    setLoading(true)
    setError('')
    previewSubscription(target.id, format)
      .then((res) => active && setText(res))
      .catch((err) => {
        if (!active) return
        setText('')
        setError(errorText(err, '预览失败'))
      })
      .finally(() => active && setLoading(false))
    return () => {
      active = false
    }
  }, [target, format])

  return (
    <Modal.Backdrop isOpen={target !== null} onOpenChange={(open) => !open && onClose()}>
      <Modal.Container size="lg">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{target?.name}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-3">
            <Tabs selectedKey={format} onSelectionChange={(key) => setFormat(key as PreviewFormat)}>
              <Tabs.ListContainer>
                <Tabs.List aria-label="格式">
                  {PREVIEW_FORMATS.map((item) => (
                    <Tabs.Tab key={item.id} id={item.id}>
                      {item.label}
                      <Tabs.Indicator />
                    </Tabs.Tab>
                  ))}
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>
            {error ? (
              <Alert status="danger">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description>{error}</Alert.Description>
                </Alert.Content>
              </Alert>
            ) : loading && !text ? (
              <div className="flex justify-center py-10">
                <Spinner />
              </div>
            ) : (
              <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-secondary p-3 font-mono text-xs">
                {text || '（空）'}
              </pre>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="secondary"
              isDisabled={!text || loading}
              onPress={() =>
                copyText(text).then(
                  () => toast.success('已复制'),
                  () => toast.danger('复制失败，请手动选择文本'),
                )
              }
            >
              <Copy />
              复制
            </Button>
            <Button slot="close">关闭</Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

export type SourcePreview = { name: string; count: number; names: string[]; warnings?: string[] }

export function SourcePreviewModal({ target, onClose }: { target: SourcePreview | null; onClose: () => void }) {
  const warnings = target?.warnings ?? []
  return (
    <Modal.Backdrop isOpen={target !== null} onOpenChange={(open) => !open && onClose()}>
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading className="flex items-center gap-2">
              {target?.name}
              <Chip size="sm">{target?.count ?? 0}</Chip>
            </Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-3">
            {warnings.length > 0 && (
              <Alert status="warning" className="shrink-0">
                <Alert.Indicator />
                <Alert.Content className="min-w-0">
                  <Disclosure>
                    <Disclosure.Heading>
                      <Button slot="trigger" variant="ghost" size="sm" className="-ms-2">
                        去重移除了 {warnings.length} 个重复节点
                        <Disclosure.Indicator />
                      </Button>
                    </Disclosure.Heading>
                    <Disclosure.Content>
                      <Disclosure.Body>
                        <ul className="flex flex-col gap-1 pt-1 text-xs">
                          {warnings.map((warning, i) => (
                            <li key={i} className="break-all">
                              {warning.replace(/^去重：/, '')}
                            </li>
                          ))}
                        </ul>
                      </Disclosure.Body>
                    </Disclosure.Content>
                  </Disclosure>
                </Alert.Content>
              </Alert>
            )}
            {target && target.names.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted">没有解析到节点</p>
            ) : (
              <ul className="grid shrink-0 gap-x-4 sm:grid-cols-2">
                {target?.names.map((name, i) => (
                  <li key={i} className="truncate border-b border-separator py-1.5 font-mono text-xs" title={name}>
                    {name}
                  </li>
                ))}
              </ul>
            )}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
