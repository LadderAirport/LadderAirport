import { useEffect, useState } from 'react'
import {
  Button,
  Description,
  Disclosure,
  FieldError,
  Form,
  Input,
  Label,
  Modal,
  NumberField,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  toast,
} from '@heroui/react'
import { Plus } from '@gravity-ui/icons'
import { useNavigate } from 'react-router-dom'
import { bootstrapNode, type NodeInstallInfo } from '../../api/client'
import { errorText } from '../../components/common'
import { InstallPanel } from './InstallPanel'
import { normalizeHost, parseLabels } from './useFleet'

type Mode = 'push' | 'uplink'
type Errors = Partial<Record<'name' | 'address' | 'port' | 'public', string>>

const HOST_ERROR = '只填主机名或 IP，不带协议、端口或路径'

export function AddNodeModal({
  isOpen,
  onClose,
  onCreated,
}: {
  isOpen: boolean
  onClose: () => void
  onCreated: () => void
}) {
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [mode, setMode] = useState<Mode>('push')
  const [address, setAddress] = useState('')
  const [port, setPort] = useState(50051)
  const [publicAddress, setPublicAddress] = useState('')
  const [labels, setLabels] = useState('')
  const [agentVersion, setAgentVersion] = useState('latest')
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState(false)
  const [info, setInfo] = useState<NodeInstallInfo | null>(null)

  useEffect(() => {
    if (!isOpen) return
    setName('')
    setMode('push')
    setAddress('')
    setPort(50051)
    setPublicAddress('')
    setLabels('')
    setAgentVersion('latest')
    setErrors({})
    setBusy(false)
    setInfo(null)
  }, [isOpen])

  const uplink = mode === 'uplink'

  async function submit() {
    if (busy) return
    const next: Errors = {}
    const controlHost = uplink ? '' : normalizeHost(address)
    const clientHost = normalizeHost(publicAddress)
    if (!name.trim()) next.name = '填写节点名称'
    if (!uplink && address.trim() && !controlHost) next.address = HOST_ERROR
    if (!uplink && (!Number.isInteger(port) || port < 1 || port > 65535)) next.port = '端口范围 1–65535'
    if (publicAddress.trim() && !clientHost) next.public = HOST_ERROR
    setErrors(next)
    if (Object.keys(next).length > 0) return
    setBusy(true)
    try {
      const created = await bootstrapNode({
        name: name.trim(),
        control_mode: mode,
        address: uplink ? undefined : controlHost || undefined,
        grpc_port: uplink ? undefined : port,
        public_address: clientHost || undefined,
        labels: parseLabels(labels),
        agent_version: agentVersion.trim() || 'latest',
      })
      setInfo(created)
      onCreated()
      toast.success(`已创建节点 ${created.node.name}`)
    } catch (err) {
      toast.danger(errorText(err, '创建节点失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && !busy && onClose()} isDismissable={!busy}>
      <Modal.Container size="lg">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Icon>
              <Plus className="size-5" />
            </Modal.Icon>
            <Modal.Heading>{info ? `安装 ${info.node.name}` : '接入节点'}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            {info ? (
              <InstallPanel info={info} />
            ) : (
              <Form
                id="add-node-form"
                validationBehavior="aria"
                className="flex flex-col gap-4"
                onSubmit={(e) => {
                  e.preventDefault()
                  void submit()
                }}
              >
                <TextField isRequired autoFocus value={name} onChange={setName} isInvalid={!!errors.name} maxLength={80}>
                  <Label>名称</Label>
                  <Input placeholder="香港 01" />
                  <FieldError>{errors.name}</FieldError>
                </TextField>

                <div className="flex flex-col gap-2">
                  <Label>控制方式</Label>
                  <ToggleButtonGroup
                    aria-label="控制方式"
                    selectionMode="single"
                    disallowEmptySelection
                    selectedKeys={[mode]}
                    onSelectionChange={(keys) => {
                      const key = Array.from(keys)[0]
                      if (key === 'push' || key === 'uplink') setMode(key)
                    }}
                  >
                    <ToggleButton id="push">push</ToggleButton>
                    <ToggleButton id="uplink">
                      <ToggleButtonGroup.Separator />
                      uplink
                    </ToggleButton>
                  </ToggleButtonGroup>
                  <Description>
                    {uplink ? '节点主动连接 Panel，适合 NAT 后的机器' : 'Panel 通过 mTLS gRPC 连接节点'}
                  </Description>
                </div>

                {!uplink && (
                  <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
                    <TextField value={address} onChange={setAddress} isInvalid={!!errors.address}>
                      <Label>控制地址</Label>
                      <Input placeholder="留空则注册时自动填写" className="font-mono" />
                      <FieldError>{errors.address}</FieldError>
                    </TextField>
                    <NumberField
                      value={port}
                      onChange={setPort}
                      minValue={1}
                      maxValue={65535}
                      formatOptions={{ useGrouping: false }}
                      isInvalid={!!errors.port}
                    >
                      <Label>gRPC 端口</Label>
                      <NumberField.Group>
                        <NumberField.Input className="font-mono" />
                      </NumberField.Group>
                      <FieldError>{errors.port}</FieldError>
                    </NumberField>
                  </div>
                )}

                <TextField value={publicAddress} onChange={setPublicAddress} isInvalid={!!errors.public}>
                  <Label>订阅地址</Label>
                  <Input placeholder={uplink ? '客户端连接的主机名或 IP' : '留空则使用控制地址'} className="font-mono" />
                  <FieldError>{errors.public}</FieldError>
                </TextField>

                <TextField value={labels} onChange={setLabels}>
                  <Label>标签</Label>
                  <Input placeholder="hk, edge" />
                </TextField>

                <Disclosure>
                  <Disclosure.Heading>
                    <Button slot="trigger" variant="ghost" size="sm">
                      高级
                      <Disclosure.Indicator />
                    </Button>
                  </Disclosure.Heading>
                  <Disclosure.Content>
                    <Disclosure.Body className="pt-3">
                      <TextField value={agentVersion} onChange={setAgentVersion}>
                        <Label>Agent 版本</Label>
                        <Input placeholder="latest" className="font-mono" />
                      </TextField>
                    </Disclosure.Body>
                  </Disclosure.Content>
                </Disclosure>
              </Form>
            )}
          </Modal.Body>
          <Modal.Footer>
            {info ? (
              <>
                <Button variant="tertiary" slot="close">
                  完成
                </Button>
                <Button
                  onPress={() => {
                    onClose()
                    navigate(`/nodes/${info.node.id}`)
                  }}
                >
                  查看节点
                </Button>
              </>
            ) : (
              <>
                <Button variant="tertiary" slot="close" isDisabled={busy}>
                  取消
                </Button>
                <Button type="submit" form="add-node-form" isPending={busy}>
                  创建并生成命令
                </Button>
              </>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
