import { useState } from 'react'
import {
  Button,
  FieldError,
  Input,
  InputGroup,
  Label,
  ListBox,
  NumberField,
  Select,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  type Key,
} from '@heroui/react'
import { Dice3, Eye, EyeSlash } from '@gravity-ui/icons'
import type { Field } from '../../api/client'
import { IconAction } from '../../components/common'
import { fieldLabel, isPortField, optionLabel, randomPort } from './params'

type Props = {
  field: Field
  value: unknown
  error?: string
  isDisabled?: boolean
  onChange: (value: unknown) => void
}

/** One template field rendered with the matching HeroUI control. */
export function ParamField({ field, value, error, isDisabled, onChange }: Props) {
  const label = fieldLabel(field)
  const placeholder = field.default !== undefined && field.default !== '' ? String(field.default) : undefined

  if (field.type === 'bool') {
    return (
      <Switch isSelected={Boolean(value)} isDisabled={isDisabled} onChange={onChange}>
        <Switch.Content>
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
          {label}
        </Switch.Content>
      </Switch>
    )
  }

  if (field.type === 'select') {
    const options = field.options ?? []
    const current = value === undefined || value === null ? '' : String(value)
    // Few options read better as a segmented control (DESIGN.md §4).
    if (options.length <= 4) {
      return (
        <div className="flex flex-col gap-1">
          <Label>{label}</Label>
          <ToggleButtonGroup
            aria-label={label}
            size="sm"
            selectionMode="single"
            disallowEmptySelection
            isDisabled={isDisabled}
            selectedKeys={[optionKey(current)]}
            onSelectionChange={(keys) => {
              const key = [...keys][0]
              if (key !== undefined) onChange(fromOptionKey(key))
            }}
          >
            {options.map((opt, i) => (
              <ToggleButton key={optionKey(opt)} id={optionKey(opt)}>
                {i > 0 && <ToggleButtonGroup.Separator />}
                {optionLabel(field, opt)}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </div>
      )
    }
    return (
      <Select
        fullWidth
        isDisabled={isDisabled}
        isInvalid={!!error}
        value={optionKey(current)}
        onChange={(key) => key !== null && onChange(fromOptionKey(key as Key))}
      >
        <Label>{label}</Label>
        <Select.Trigger>
          <Select.Value />
          <Select.Indicator />
        </Select.Trigger>
        <FieldError>{error}</FieldError>
        <Select.Popover>
          <ListBox>
            {options.map((opt) => (
              <ListBox.Item key={optionKey(opt)} id={optionKey(opt)} textValue={optionLabel(field, opt)}>
                {optionLabel(field, opt)}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
          </ListBox>
        </Select.Popover>
      </Select>
    )
  }

  if (field.type === 'int') {
    const num = value === '' || value === undefined || value === null ? Number.NaN : Number(value)
    const port = isPortField(field)
    return (
      <div className="flex items-start gap-1">
        <NumberField
          fullWidth
          isRequired={field.required}
          isDisabled={isDisabled}
          isInvalid={!!error}
          value={num}
          minValue={port ? 1 : 0}
          maxValue={port ? 65535 : undefined}
          formatOptions={{ useGrouping: false, maximumFractionDigits: 0 }}
          onChange={(v) => onChange(v === undefined || Number.isNaN(v) ? '' : v)}
        >
          <Label>{label}</Label>
          <NumberField.Group>
            <NumberField.Input placeholder={placeholder} className="font-mono" />
          </NumberField.Group>
          <FieldError>{error}</FieldError>
        </NumberField>
        {field.name === 'port' && (
          <div className="pt-6">
            <IconAction icon={Dice3} label="随机端口" isDisabled={isDisabled} onPress={() => onChange(randomPort())} />
          </div>
        )}
      </div>
    )
  }

  if (field.type === 'password') {
    return <SecretInput label={label} value={value} error={error} isDisabled={isDisabled} isRequired={field.required} onChange={onChange} />
  }

  return (
    <TextField
      fullWidth
      isRequired={field.required}
      isDisabled={isDisabled}
      isInvalid={!!error}
      value={value === undefined || value === null ? '' : String(value)}
      onChange={onChange}
    >
      <Label>{label}</Label>
      <Input placeholder={placeholder} />
      <FieldError>{error}</FieldError>
    </TextField>
  )
}

function SecretInput({
  label,
  value,
  error,
  isDisabled,
  isRequired,
  onChange,
}: {
  label: string
  value: unknown
  error?: string
  isDisabled?: boolean
  isRequired?: boolean
  onChange: (v: string) => void
}) {
  const [visible, setVisible] = useState(false)
  return (
    <TextField
      fullWidth
      isRequired={isRequired}
      isDisabled={isDisabled}
      isInvalid={!!error}
      value={value === undefined || value === null ? '' : String(value)}
      onChange={onChange}
    >
      <Label>{label}</Label>
      <InputGroup>
        <InputGroup.Input type={visible ? 'text' : 'password'} autoComplete="new-password" placeholder="留空自动生成" />
        <InputGroup.Suffix className="pe-0">
          <Button isIconOnly size="sm" variant="ghost" aria-label={visible ? '隐藏' : '显示'} onPress={() => setVisible(!visible)}>
            {visible ? <EyeSlash /> : <Eye />}
          </Button>
        </InputGroup.Suffix>
      </InputGroup>
      <FieldError>{error}</FieldError>
    </TextField>
  )
}

// React Aria keys cannot be empty strings; "" is a real option ("默认").
const EMPTY_KEY = '__default__'
function optionKey(opt: string): string {
  return opt === '' ? EMPTY_KEY : opt
}
function fromOptionKey(key: Key): string {
  return key === EMPTY_KEY ? '' : String(key)
}
