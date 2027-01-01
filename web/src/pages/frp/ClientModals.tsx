import { useEffect, useState } from 'react'
import { Button, Modal, toast } from '@heroui/react'
import { ArrowsRotateRight } from '@gravity-ui/icons'
import {
  createFRPClient,
  rotateFRPClientToken,
  updateFRPClient,
  upgradeFRPClient,
  type FRPLatestRelease,
  type ManagedFRPClient,
} from '@/api/client'
import { CopyField, errorText } from '@/components/common'
import { confirm } from '@/components/confirm'
import { Advanced, ModalActions, SwitchField, TextInput } from '@/components/form'

export function ClientEditor({
  client,
  isOpen,
  onClose,
  onSaved,
}: {
  /** null = create. */
  client: ManagedFRPClient | null
  isOpen: boolean
  onClose: () => void
  onSaved: (client: ManagedFRPClient, generatedToken?: string) => void
}) {
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [showErrors, setShowErrors] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    setName(client?.name ?? '')
    setNote(client?.note ?? '')
    setEnabled(client?.enabled ?? true)
    setShowErrors(false)
  }, [isOpen, client])

  async function submit() {
    if (!name.trim()) {
      setShowErrors(true)
      return
    }
    setSaving(true)
    try {
      const body = { name: name.trim(), note: note.trim(), enabled }
      if (client) {
        onSaved(await updateFRPClient(client.id, body))
        toast.success('客户端已保存')
      } else {
        const res = await createFRPClient(body)
        onSaved(res.client, res.generated_token)
        toast.success('客户端已创建')
      }
    } catch (err) {
      toast.danger(errorText(err, client ? '保存客户端失败' : '创建客户端失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && !saving && onClose()}>
      <Modal.Container size="sm">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{client ? '编辑客户端' : '新建客户端'}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <TextInput label="名称" value={name} onChange={setName} placeholder="home-nas" autoFocus error={showErrors && !name.trim() ? '填写名称' : ''} />
            <TextInput label="备注" value={note} onChange={setNote} />
            <SwitchField label="启用" isSelected={enabled} onChange={setEnabled} />
          </Modal.Body>
          <Modal.Footer>
            <ModalActions onCancel={onClose} submitLabel={client ? '保存' : '创建客户端'} pending={saving} onSubmit={() => void submit()} />
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

export function TokenModal({
  client,
  token,
  panelURL,
  onClose,
  onRotated,
}: {
  client: ManagedFRPClient | null
  token: string
  panelURL: string
  onClose: () => void
  onRotated: (token: string) => void
}) {
  const [rotating, setRotating] = useState(false)

  async function rotate() {
    if (!client || rotating) return
    const ok = await confirm({
      title: '轮换令牌',
      body: '旧令牌立即失效，客户端需用新命令重启。',
      action: '轮换令牌',
      danger: true,
    })
    if (!ok) return
    setRotating(true)
    try {
      const res = await rotateFRPClientToken(client.id)
      onRotated(res.client_token)
      toast.success('令牌已轮换')
    } catch (err) {
      toast.danger(errorText(err, '轮换令牌失败'))
    } finally {
      setRotating(false)
    }
  }

  return (
    <Modal.Backdrop isOpen={client !== null} onOpenChange={(open) => !open && onClose()}>
      <Modal.Container size="lg">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{client?.name} 启动命令</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <CopyField label="在内网设备上运行" value={`ladder-frpc -panel ${panelURL} -f ${token}`} />
            <Advanced title="令牌">
              <CopyField label="客户端令牌" value={token} />
              <div>
                <Button variant="danger-soft" size="sm" isPending={rotating} onPress={() => void rotate()}>
                  {!rotating && <ArrowsRotateRight />}
                  轮换令牌
                </Button>
              </div>
            </Advanced>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" onPress={onClose}>
              关闭
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

export function UpgradeModal({
  client,
  latest,
  onClose,
  onDone,
}: {
  client: ManagedFRPClient | null
  latest: FRPLatestRelease | null
  onClose: () => void
  onDone: () => void
}) {
  const [version, setVersion] = useState('')
  const [url, setUrl] = useState('')
  const [sha, setSha] = useState('')
  const [showErrors, setShowErrors] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!client) return
    setVersion(latest?.version || 'latest')
    setUrl('')
    setSha('')
    setShowErrors(false)
  }, [client, latest])

  const shaMissing = Boolean(url.trim()) && !/^[0-9a-fA-F]{64}$/.test(sha.trim())

  async function submit() {
    if (!client || busy) return
    if (shaMissing) {
      setShowErrors(true)
      return
    }
    setBusy(true)
    try {
      const res = await upgradeFRPClient(client.id, {
        version: version.trim() || 'latest',
        download_url: url.trim() || undefined,
        sha256: sha.trim() || undefined,
      })
      toast.success(res.message || `已下发升级到 ${res.version}`)
      onClose()
      onDone()
    } catch (err) {
      toast.danger(errorText(err, '升级客户端失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal.Backdrop isOpen={client !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <Modal.Container size="sm">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>升级 {client?.name}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <TextInput
              label="目标版本"
              value={version}
              onChange={setVersion}
              mono
              placeholder="latest"
              description={`当前 ${client?.version || '未知'}${latest?.version ? ` · 最新 ${latest.version}` : ''}`}
            />
            <Advanced title="自定义下载">
              <TextInput label="下载地址" value={url} onChange={setUrl} type="url" mono placeholder="https://mirror.example.com/ladder-frpc.tar.gz" />
              {url.trim() && (
                <TextInput
                  label="SHA-256"
                  value={sha}
                  onChange={setSha}
                  mono
                  error={showErrors && shaMissing ? '填写 64 位十六进制 SHA-256' : ''}
                />
              )}
            </Advanced>
          </Modal.Body>
          <Modal.Footer>
            <ModalActions onCancel={onClose} submitLabel="开始升级" pending={busy} onSubmit={() => void submit()} />
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
