import { Alert, Button, Input, Label, Modal, Switch, TextField } from '@heroui/react'

export type UserDraft = { open: boolean; id: string | null; name: string; note: string; enabled: boolean }

export const CLOSED_USER: UserDraft = { open: false, id: null, name: '', note: '', enabled: true }

export function UserEditor({
  draft,
  onChange,
  error,
  saving,
  onClose,
  onSave,
}: {
  draft: UserDraft
  onChange: (patch: Partial<UserDraft>) => void
  error: string
  saving: boolean
  onClose: () => void
  onSave: () => void
}) {
  return (
    <Modal.Backdrop isOpen={draft.open} onOpenChange={(open) => !open && onClose()} isDismissable={!saving}>
      <Modal.Container size="sm">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{draft.id ? '编辑用户' : '新建用户'}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <form
              id="user-form"
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault()
                onSave()
              }}
            >
              {error && (
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>{error}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
              <TextField value={draft.name} onChange={(name) => onChange({ name })} autoFocus isRequired>
                <Label>用户名</Label>
                <Input placeholder="例如：alice" />
              </TextField>
              <TextField value={draft.note} onChange={(note) => onChange({ note })}>
                <Label>备注</Label>
                <Input placeholder="例如：家里的路由器" />
              </TextField>
              <Switch isSelected={draft.enabled} onChange={(enabled) => onChange({ enabled })}>
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                  启用
                </Switch.Content>
              </Switch>
            </form>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" isDisabled={saving} onPress={onClose}>
              取消
            </Button>
            <Button type="submit" form="user-form" isPending={saving}>
              {draft.id ? '保存' : '创建用户'}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
