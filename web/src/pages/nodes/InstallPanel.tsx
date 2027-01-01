import { useEffect, useState } from 'react'
import { Button, Modal, Skeleton, Tabs } from '@heroui/react'
import { Terminal } from '@gravity-ui/icons'
import type { NodeInstallInfo } from '../../api/client'
import { CopyField } from '../../components/common'

/** Install / pairing material for one node: shell command or QR for app clients. */
export function InstallPanel({ info }: { info: NodeInstallInfo }) {
  const panelUrl = info.panel_base_url || window.location.origin
  const pairing = JSON.stringify({ panel_url: panelUrl, node_id: info.node.id, token: info.token })
  return (
    <Tabs className="w-full">
      <Tabs.ListContainer>
        <Tabs.List aria-label="安装方式">
          <Tabs.Tab id="shell">
            安装命令
            <Tabs.Indicator />
          </Tabs.Tab>
          <Tabs.Tab id="qr">
            扫码配对
            <Tabs.Indicator />
          </Tabs.Tab>
        </Tabs.List>
      </Tabs.ListContainer>
      <Tabs.Panel id="shell" className="flex flex-col gap-4 pt-4">
        <CopyField label="在目标服务器以 root 执行" value={info.install_command} />
        {info.upgrade_command && <CopyField label="已安装过：升级命令" value={info.upgrade_command} />}
        <span className="text-xs text-muted">注册令牌 15 分钟内有效，只能使用一次。</span>
      </Tabs.Panel>
      <Tabs.Panel id="qr" className="flex flex-col items-center gap-4 pt-4">
        <PairingQR payload={pairing} />
        <CopyField label="配对数据" value={pairing} className="w-full" />
      </Tabs.Panel>
    </Tabs>
  )
}

function PairingQR({ payload }: { payload: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let active = true
    setSrc('')
    import('qrcode')
      .then((QRCode) => QRCode.toDataURL(payload, { width: 240, margin: 2 }))
      .then(
        (url) => active && setSrc(url),
        () => undefined,
      )
    return () => {
      active = false
    }
  }, [payload])
  if (!src) return <Skeleton className="size-60 rounded-lg" />
  return <img src={src} alt="节点配对二维码" className="size-60 rounded-lg" />
}

export type InstallView = { mode: 'install' | 'upgrade'; info: NodeInstallInfo; command?: string }

/** Modal for an existing node's install command, or a manual upgrade fallback. */
export function InstallModal({ view, onClose }: { view: InstallView | null; onClose: () => void }) {
  return (
    <Modal.Backdrop isOpen={!!view} onOpenChange={(open) => !open && onClose()}>
      <Modal.Container size="lg">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Icon>
              <Terminal className="size-5" />
            </Modal.Icon>
            <Modal.Heading>
              {view?.mode === 'upgrade' ? '手动升级' : '安装命令'} · {view?.info.node.name}
            </Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            {view?.mode === 'upgrade' ? (
              <div className="flex flex-col gap-3">
                <CopyField
                  label={`远程升级不可用，在节点上以 root 执行${view.info.recommended_agent_version ? `（→ ${view.info.recommended_agent_version}）` : ''}`}
                  value={view.command || view.info.upgrade_command || ''}
                />
                <span className="text-xs text-muted">保留现有令牌、证书和配置。</span>
              </div>
            ) : (
              view && <InstallPanel info={view.info} />
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" slot="close">
              关闭
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
