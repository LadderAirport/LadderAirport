import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { parseDate } from '@internationalized/date'
import {
  Alert,
  Button,
  Calendar,
  Chip,
  DateField,
  DatePicker,
  Description,
  Disclosure,
  Input,
  Label,
  ListBox,
  Modal,
  NumberField,
  Select,
  Switch,
  TextArea,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from '@heroui/react'
import type { SourceEditorState, TrafficUnit } from './types'

const INTERVAL_PRESETS = [
  { id: '0', label: '手动', seconds: 0 },
  { id: '21600', label: '6 小时', seconds: 21600 },
  { id: '43200', label: '12 小时', seconds: 43200 },
  { id: '86400', label: '每天', seconds: 86400 },
] as const

type IntervalChoice = (typeof INTERVAL_PRESETS)[number]['id'] | 'custom'

function presetFor(interval: SourceEditorState['interval']): IntervalChoice {
  return INTERVAL_PRESETS.find((p) => String(p.seconds) === String(interval))?.id ?? 'custom'
}

function AutoManual({
  label,
  manual,
  onChange,
}: {
  label: string
  manual: boolean
  onChange: (manual: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-sm font-medium">{label}</span>
      <ToggleButtonGroup
        aria-label={label}
        size="sm"
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={[manual ? 'manual' : 'auto']}
        onSelectionChange={(keys) => onChange(Array.from(keys)[0] === 'manual')}
      >
        <ToggleButton id="auto">自动</ToggleButton>
        <ToggleButton id="manual">
          <ToggleButtonGroup.Separator />
          手动
        </ToggleButton>
      </ToggleButtonGroup>
    </div>
  )
}

function safeParseDate(value: string) {
  try {
    return value ? parseDate(value) : null
  } catch {
    return null
  }
}

export function SourceEditor({
  editor,
  setEditor,
  error,
  saving,
  onClose,
  onSave,
}: {
  editor: SourceEditorState
  setEditor: Dispatch<SetStateAction<SourceEditorState>>
  error: string
  saving: boolean
  onClose: () => void
  onSave: () => void
}) {
  const [intervalChoice, setIntervalChoice] = useState<IntervalChoice>('86400')
  const [headersOpen, setHeadersOpen] = useState(false)

  useEffect(() => {
    if (!editor.open) return
    setIntervalChoice(presetFor(editor.interval))
    setHeadersOpen(editor.headers.trim() !== '')
    // Reset only when a different editor session starts.
  }, [editor.open, editor.id])

  const patch = (partial: Partial<SourceEditorState>) => setEditor((current) => ({ ...current, ...partial }))
  const headerCount = editor.headers.split('\n').filter((line) => line.trim()).length

  return (
    <Modal.Backdrop isOpen={editor.open} onOpenChange={(open) => !open && onClose()} isDismissable={!saving}>
      <Modal.Container size="md" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{editor.id ? '编辑外部源' : '添加外部源'}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-5">
            {error && (
              <Alert status="danger">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description>{error}</Alert.Description>
                </Alert.Content>
              </Alert>
            )}

            <div className="flex items-end gap-4">
              <TextField className="flex-1" value={editor.name} onChange={(name) => patch({ name })} autoFocus isRequired>
                <Label>名称</Label>
                <Input placeholder="例如：某机场" />
              </TextField>
              <Switch isSelected={editor.enabled} onChange={(enabled) => patch({ enabled })} className="pb-2">
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                  启用
                </Switch.Content>
              </Switch>
            </div>

            <TextField value={editor.url} onChange={(url) => patch({ url })} isRequired>
              <Label>订阅 URL</Label>
              <Input placeholder="https://…" className="font-mono text-xs" />
            </TextField>

            <TextField value={editor.websiteUrl} onChange={(websiteUrl) => patch({ websiteUrl })}>
              <Label>官网</Label>
              <Input placeholder="https://…" className="font-mono text-xs" />
              <Description>留空时从响应头 profile-web-page-url 自动获取</Description>
            </TextField>

            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">自动刷新</span>
              <div className="flex flex-wrap items-center gap-3">
                <ToggleButtonGroup
                  aria-label="自动刷新"
                  size="sm"
                  selectionMode="single"
                  disallowEmptySelection
                  selectedKeys={[intervalChoice]}
                  onSelectionChange={(keys) => {
                    const choice = Array.from(keys)[0] as IntervalChoice | undefined
                    if (!choice) return
                    setIntervalChoice(choice)
                    const preset = INTERVAL_PRESETS.find((p) => p.id === choice)
                    if (preset) patch({ interval: preset.seconds })
                  }}
                >
                  {[...INTERVAL_PRESETS, { id: 'custom' as const, label: '自定义' }].map((item, i) => (
                    <ToggleButton key={item.id} id={item.id}>
                      {i > 0 && <ToggleButtonGroup.Separator />}
                      {item.label}
                    </ToggleButton>
                  ))}
                </ToggleButtonGroup>
                {intervalChoice === 'custom' && (
                  <NumberField
                    aria-label="刷新间隔（秒）"
                    className="w-40"
                    minValue={0}
                    step={60}
                    value={Number(editor.interval) || 0}
                    onChange={(value) => patch({ interval: Number.isFinite(value) ? (value as number) : 0 })}
                    formatOptions={{ style: 'unit', unit: 'second', unitDisplay: 'short' }}
                  >
                    <NumberField.Group>
                      <NumberField.Input />
                    </NumberField.Group>
                  </NumberField>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-2">
                <AutoManual
                  label="到期"
                  manual={editor.expireManual}
                  onChange={(manual) => patch({ expireManual: manual, expireDate: manual ? editor.expireDate : '' })}
                />
                {editor.expireManual && (
                  <DatePicker
                    aria-label="到期日期"
                    className="sm:w-64"
                    value={safeParseDate(editor.expireDate)}
                    onChange={(value) => patch({ expireDate: value ? value.toString() : '' })}
                  >
                    <DateField.Group fullWidth>
                      <DateField.Input>{(segment) => <DateField.Segment segment={segment} />}</DateField.Input>
                      <DateField.Suffix>
                        <DatePicker.Trigger>
                          <DatePicker.TriggerIndicator />
                        </DatePicker.Trigger>
                      </DateField.Suffix>
                    </DateField.Group>
                    <DatePicker.Popover>
                      <Calendar aria-label="到期日期">
                        <Calendar.Header>
                          <Calendar.YearPickerTrigger>
                            <Calendar.YearPickerTriggerHeading />
                            <Calendar.YearPickerTriggerIndicator />
                          </Calendar.YearPickerTrigger>
                          <Calendar.NavButton slot="previous" />
                          <Calendar.NavButton slot="next" />
                        </Calendar.Header>
                        <Calendar.Grid>
                          <Calendar.GridHeader>{(day) => <Calendar.HeaderCell>{day}</Calendar.HeaderCell>}</Calendar.GridHeader>
                          <Calendar.GridBody>{(date) => <Calendar.Cell date={date} />}</Calendar.GridBody>
                        </Calendar.Grid>
                        <Calendar.YearPickerGrid>
                          <Calendar.YearPickerGridBody>
                            {({ year }) => <Calendar.YearPickerCell year={year} />}
                          </Calendar.YearPickerGridBody>
                        </Calendar.YearPickerGrid>
                      </Calendar>
                    </DatePicker.Popover>
                  </DatePicker>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <AutoManual
                  label="套餐流量"
                  manual={editor.trafficManual}
                  onChange={(manual) =>
                    patch({
                      trafficManual: manual,
                      trafficTotalValue: manual ? editor.trafficTotalValue : '',
                      trafficUsedValue: manual ? editor.trafficUsedValue : '',
                    })
                  }
                />
                {editor.trafficManual && (
                  <div className="flex items-center gap-1.5">
                    <TextField className="min-w-0 flex-1" aria-label="已用流量" value={editor.trafficUsedValue} onChange={(v) => patch({ trafficUsedValue: v })}>
                      <Input inputMode="decimal" placeholder="已用" className="font-mono text-xs" />
                    </TextField>
                    <span className="text-muted">/</span>
                    <TextField className="min-w-0 flex-1" aria-label="套餐总量" value={editor.trafficTotalValue} onChange={(v) => patch({ trafficTotalValue: v })}>
                      <Input inputMode="decimal" placeholder="总量" className="font-mono text-xs" />
                    </TextField>
                    <Select
                      aria-label="单位"
                      className="w-24 shrink-0"
                      value={editor.trafficUnit}
                      onChange={(value) => value && patch({ trafficUnit: value as TrafficUnit })}
                    >
                      <Select.Trigger>
                        <Select.Value />
                        <Select.Indicator />
                      </Select.Trigger>
                      <Select.Popover>
                        <ListBox>
                          {(['MB', 'GB', 'TB'] as const).map((unit) => (
                            <ListBox.Item key={unit} id={unit} textValue={unit}>
                              {unit}
                              <ListBox.ItemIndicator />
                            </ListBox.Item>
                          ))}
                        </ListBox>
                      </Select.Popover>
                    </Select>
                  </div>
                )}
              </div>
            </div>

            <Disclosure isExpanded={headersOpen} onExpandedChange={setHeadersOpen}>
              <Disclosure.Heading>
                <Button slot="trigger" variant="ghost" size="sm">
                  请求头
                  {headerCount > 0 && <Chip size="sm">{headerCount}</Chip>}
                  <Disclosure.Indicator />
                </Button>
              </Disclosure.Heading>
              <Disclosure.Content>
                <Disclosure.Body className="pt-2">
                  <TextField value={editor.headers} onChange={(headers) => patch({ headers })} aria-label="请求头">
                    <TextArea rows={3} className="font-mono text-xs" placeholder={'User-Agent: ClashMeta\nAuthorization: Bearer xyz'} />
                    <Description>每行一个 Key: Value</Description>
                  </TextField>
                </Disclosure.Body>
              </Disclosure.Content>
            </Disclosure>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" isDisabled={saving} onPress={onClose}>
              取消
            </Button>
            <Button isPending={saving} onPress={onSave}>
              {editor.id ? '保存' : '添加外部源'}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
