import { useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Chip,
  Description,
  Disclosure,
  FieldError,
  Form,
  Input,
  Label,
  ListBox,
  Modal,
  Select,
  Switch,
  TextField,
  toast,
} from '@heroui/react'
import { ArrowsOppositeToDots, Key as KeyIcon } from '@gravity-ui/icons'
import { createInbound, updateInbound, type InboundConfig, type Template } from '../../api/client'
import { errorText } from '../../components/common'
import { ParamField } from './ParamField'
import { SecretField } from './SecretField'
import {
  ADVANCED_FIELDS,
  defaultsFromFields,
  isFieldVisible,
  requestParams,
  secretEntries,
  validateParams,
  valuesFromInbound,
} from './params'

type Props = {
  isOpen: boolean
  templates: Template[]
  /** Inbound being edited; null creates a new one. */
  inbound: InboundConfig | null
  /** Open the credentials section expanded. */
  showCredentials?: boolean
  onOpenChange: (open: boolean) => void
  /** `created` is true right after a create. */
  onSaved: (inbound: InboundConfig, created: boolean) => void
}

export function InboundEditor({ isOpen, templates, inbound: initial, showCredentials, onOpenChange, onSaved }: Props) {
  // After a create the dialog stays open on the new inbound to show its credentials.
  const [inbound, setInbound] = useState(initial)
  const editing = !!inbound
  const [name, setName] = useState(inbound?.name ?? '')
  const [protocol, setProtocol] = useState(inbound?.protocol ?? templates[0]?.protocol ?? '')
  const [enabled, setEnabled] = useState(inbound?.enabled ?? true)
  const template = useMemo(() => templates.find((t) => t.protocol === protocol), [templates, protocol])
  const [params, setParams] = useState<Record<string, unknown>>(() =>
    template ? (inbound ? valuesFromInbound(template.fields, inbound.params) : defaultsFromFields(template.fields)) : {},
  )
  const [nameError, setNameError] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [credsOpen, setCredsOpen] = useState(!!showCredentials)

  const fields = template?.fields ?? []
  const visible = fields.filter((f) => isFieldVisible(f, params, fields))
  const main = visible.filter((f) => !ADVANCED_FIELDS.has(f.name))
  const advanced = visible.filter((f) => ADVANCED_FIELDS.has(f.name))
  const secrets = secretEntries(inbound?.params)

  function pickProtocol(next: string) {
    setProtocol(next)
    setErrors({})
    const t = templates.find((item) => item.protocol === next)
    setParams(t ? defaultsFromFields(t.fields) : {})
  }

  function setParam(key: string, value: unknown) {
    const next = { ...params, [key]: value }
    setParams(next)
    if (errors[key]) setErrors(validateParams(fields, next))
  }

  async function save() {
    if (saving || !template) return
    const trimmed = name.trim()
    const nextNameError = trimmed ? '' : '请填写名称'
    const nextErrors = validateParams(fields, params)
    setNameError(nextNameError)
    setErrors(nextErrors)
    if (nextNameError || Object.keys(nextErrors).length > 0) return
    setSaving(true)
    try {
      if (inbound) {
        const updated = await updateInbound(inbound.id, { name: trimmed, params: requestParams(fields, params, true), enabled })
        toast.success('入站已保存')
        onSaved(updated, false)
      } else {
        const created = await createInbound({ name: trimmed, protocol, params: requestParams(fields, params, false), enabled })
        toast.success('入站已创建，凭据已自动生成')
        setInbound(created)
        setParams(valuesFromInbound(fields, created.params))
        setCredsOpen(true)
        onSaved(created, true)
      }
    } catch (err) {
      toast.danger(errorText(err, editing ? '保存入站失败' : '创建入站失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !saving && onOpenChange(open)}>
      <Modal.Container scroll="inside">
        <Modal.Dialog className="sm:max-w-2xl">
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Icon>
              <ArrowsOppositeToDots className="size-5" />
            </Modal.Icon>
            <Modal.Heading>{editing ? '编辑入站' : '新建入站'}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <Form
              validationBehavior="aria"
              id="inbound-form"
              className="flex flex-col gap-5"
              onSubmit={(e) => {
                e.preventDefault()
                void save()
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  fullWidth
                  isRequired
                  autoFocus={!editing}
                  isDisabled={saving}
                  isInvalid={!!nameError}
                  maxLength={80}
                  value={name}
                  onChange={(v) => {
                    setName(v)
                    if (nameError) setNameError('')
                  }}
                >
                  <Label>名称</Label>
                  <Input placeholder="hk-reality" />
                  <FieldError>{nameError}</FieldError>
                </TextField>
                {editing ? (
                  <div className="flex flex-col gap-1">
                    <Label>协议</Label>
                    <div className="flex h-9 items-center gap-2">
                      <Chip variant="soft" color="accent">
                        {template?.name ?? inbound?.protocol}
                      </Chip>
                    </div>
                  </div>
                ) : (
                  <Select fullWidth isRequired isDisabled={saving} value={protocol || null} onChange={(key) => key && pickProtocol(String(key))}>
                    <Label>协议</Label>
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                        {templates.map((t) => (
                          <ListBox.Item key={t.protocol} id={t.protocol} textValue={t.name}>
                            {t.name}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                )}
              </div>

              {!template ? (
                <Alert status="warning">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Title>没有 {protocol || '该协议'} 的表单模板</Alert.Title>
                  </Alert.Content>
                </Alert>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  {main.map((f) => (
                    <ParamField key={f.name} field={f} value={params[f.name]} error={errors[f.name]} isDisabled={saving} onChange={(v) => setParam(f.name, v)} />
                  ))}
                </div>
              )}

              {advanced.length > 0 && (
                <Disclosure defaultExpanded={advanced.some((f) => !!errors[f.name])}>
                  <Disclosure.Heading>
                    <Button slot="trigger" variant="ghost" size="sm">
                      高级
                      <Disclosure.Indicator />
                    </Button>
                  </Disclosure.Heading>
                  <Disclosure.Content>
                    <Disclosure.Body className="grid gap-4 pt-3 sm:grid-cols-2">
                      {advanced.map((f) => (
                        <ParamField key={f.name} field={f} value={params[f.name]} error={errors[f.name]} isDisabled={saving} onChange={(v) => setParam(f.name, v)} />
                      ))}
                    </Disclosure.Body>
                  </Disclosure.Content>
                </Disclosure>
              )}

              {secrets.length > 0 && (
                <Disclosure isExpanded={credsOpen} onExpandedChange={setCredsOpen}>
                  <Disclosure.Heading>
                    <Button slot="trigger" variant="ghost" size="sm">
                      <KeyIcon />
                      凭据
                      <Disclosure.Indicator />
                    </Button>
                  </Disclosure.Heading>
                  <Disclosure.Content>
                    <Disclosure.Body className="grid gap-4 pt-3 sm:grid-cols-2">
                      {secrets.map((s) => (
                        <SecretField key={s.key} label={s.label} value={s.value} />
                      ))}
                    </Disclosure.Body>
                  </Disclosure.Content>
                </Disclosure>
              )}

              <Switch isSelected={enabled} isDisabled={saving} onChange={setEnabled}>
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                  启用
                </Switch.Content>
                {!editing && <Description>密码、UUID、TLS 与 Reality 密钥自动生成</Description>}
              </Switch>
            </Form>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" isDisabled={saving} onPress={() => onOpenChange(false)}>
              {editing ? '关闭' : '取消'}
            </Button>
            <Button type="submit" form="inbound-form" isPending={saving} isDisabled={!template}>
              {editing ? '保存' : '创建入站'}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
