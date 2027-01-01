import type { Key, ReactNode } from 'react'
import {
  Button,
  Description,
  Disclosure,
  Dropdown,
  FieldError,
  Input,
  Label,
  ListBox,
  NumberField,
  Select,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from '@heroui/react'
import { Ellipsis } from '@gravity-ui/icons'
import type { IconType } from '@/components/common'

/*
 * Thin form/list compositions of HeroUI parts shared across pages.
 * Layout only, no custom visuals (web/DESIGN.md).
 */

export type Option = { id: string; label: string; description?: string; disabled?: boolean }

export function SelectField({
  label,
  value,
  onChange,
  options,
  placeholder = '请选择',
  description,
  error,
  isDisabled,
  className,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: Option[]
  placeholder?: string
  description?: ReactNode
  error?: string
  isDisabled?: boolean
  className?: string
}) {
  return (
    <Select
      className={className ?? 'w-full'}
      placeholder={placeholder}
      value={value || null}
      onChange={(key) => onChange(key == null ? '' : String(key))}
      isDisabled={isDisabled}
      isInvalid={Boolean(error)}
      disabledKeys={options.filter((o) => o.disabled).map((o) => o.id)}
    >
      <Label>{label}</Label>
      <Select.Trigger>
        <Select.Value />
        <Select.Indicator />
      </Select.Trigger>
      {description && <Description>{description}</Description>}
      {error && <FieldError>{error}</FieldError>}
      <Select.Popover>
        <ListBox>
          {options.map((o) => (
            <ListBox.Item key={o.id} id={o.id} textValue={o.label}>
              <div className="flex min-w-0 flex-col">
                <Label>{o.label}</Label>
                {o.description && <Description>{o.description}</Description>}
              </div>
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  )
}

export function TextInput({
  label,
  value,
  onChange,
  placeholder,
  description,
  error,
  type,
  isRequired,
  isDisabled,
  mono,
  autoFocus,
  className,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  description?: ReactNode
  error?: string
  type?: 'text' | 'password' | 'email' | 'url'
  isRequired?: boolean
  isDisabled?: boolean
  mono?: boolean
  autoFocus?: boolean
  className?: string
}) {
  return (
    <TextField
      className={className ?? 'w-full'}
      value={value}
      onChange={onChange}
      type={type}
      isRequired={isRequired}
      isDisabled={isDisabled}
      isInvalid={Boolean(error)}
      autoFocus={autoFocus}
    >
      <Label>{label}</Label>
      <Input placeholder={placeholder} className={mono ? 'font-mono text-sm' : undefined} autoComplete="off" />
      {description && <Description>{description}</Description>}
      {error && <FieldError>{error}</FieldError>}
    </TextField>
  )
}

export function NumberInput({
  label,
  value,
  onChange,
  min,
  max,
  description,
  error,
  className,
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  description?: ReactNode
  error?: string
  className?: string
}) {
  return (
    <NumberField
      className={className ?? 'w-full'}
      value={Number.isFinite(value) ? value : NaN}
      onChange={onChange}
      minValue={min}
      maxValue={max}
      isInvalid={Boolean(error)}
      formatOptions={{ useGrouping: false }}
    >
      <Label>{label}</Label>
      <NumberField.Group>
        <NumberField.Input />
      </NumberField.Group>
      {description && <Description>{description}</Description>}
      {error && <FieldError>{error}</FieldError>}
    </NumberField>
  )
}

/** 2–5 mutually exclusive choices. */
export function ChoiceField({
  label,
  value,
  onChange,
  options,
  isDisabled,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: Option[]
  isDisabled?: boolean
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{label}</Label>
      <ToggleButtonGroup
        aria-label={label}
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={[value]}
        onSelectionChange={(keys) => {
          const next = [...keys][0]
          if (next != null) onChange(String(next))
        }}
        isDisabled={isDisabled}
        size="sm"
      >
        {options.map((o, i) => (
          <ToggleButton key={o.id} id={o.id} isDisabled={o.disabled}>
            {i > 0 && <ToggleButtonGroup.Separator />}
            {o.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </div>
  )
}

export function SwitchField({
  label,
  isSelected,
  onChange,
  isDisabled,
}: {
  label: string
  isSelected: boolean
  onChange: (value: boolean) => void
  isDisabled?: boolean
}) {
  return (
    <Switch isSelected={isSelected} onChange={onChange} isDisabled={isDisabled}>
      <Switch.Content>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
        {label}
      </Switch.Content>
    </Switch>
  )
}

/** Collapsed section for rarely used settings. */
export function Advanced({ title = '高级选项', children }: { title?: string; children: ReactNode }) {
  return (
    <Disclosure>
      <Disclosure.Heading>
        <Button slot="trigger" variant="ghost" size="sm">
          {title}
          <Disclosure.Indicator />
        </Button>
      </Disclosure.Heading>
      <Disclosure.Content>
        <Disclosure.Body className="flex flex-col gap-4 pt-3">{children}</Disclosure.Body>
      </Disclosure.Content>
    </Disclosure>
  )
}

export type MenuItem = { id: string; label: string; icon: IconType; danger?: boolean; disabled?: boolean }

/** Row "more" menu. */
export function RowMenu({ items, onAction, label = '更多操作' }: { items: MenuItem[]; onAction: (id: string) => void; label?: string }) {
  return (
    <Dropdown>
      <Button isIconOnly aria-label={label} variant="ghost" size="sm">
        <Ellipsis />
      </Button>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu
          disabledKeys={items.filter((i) => i.disabled).map((i) => i.id)}
          onAction={(key: Key) => onAction(String(key))}
        >
          {items.map(({ id, label: text, icon: Icon, danger }) => (
            <Dropdown.Item key={id} id={id} textValue={text} variant={danger ? 'danger' : undefined}>
              <Icon className={`size-4 shrink-0 ${danger ? 'text-danger' : 'text-muted'}`} />
              <Label>{text}</Label>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  )
}

/** Stacked primary/secondary line used in table cells. */
export function Cell2({ primary, secondary, mono }: { primary: ReactNode; secondary?: ReactNode; mono?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className={`truncate ${mono ? 'font-mono text-sm' : 'font-medium'}`}>{primary}</span>
      {secondary && <span className="truncate text-xs text-muted">{secondary}</span>}
    </div>
  )
}

/** One-line error text under a status, full text in the native title. */
export function ErrorLine({ text }: { text?: string }) {
  if (!text) return null
  return (
    <p className="mt-1 max-w-xs truncate text-xs text-danger" title={text}>
      {text}
    </p>
  )
}

/** Centered modal footer actions, saving state on the primary button. */
export function ModalActions({
  onCancel,
  submitLabel,
  pending,
  isDisabled,
  formId,
  onSubmit,
}: {
  onCancel: () => void
  submitLabel: string
  pending?: boolean
  isDisabled?: boolean
  formId?: string
  onSubmit?: () => void
}) {
  return (
    <>
      <Button variant="tertiary" onPress={onCancel} isDisabled={pending}>
        取消
      </Button>
      <Button
        type={formId ? 'submit' : 'button'}
        form={formId}
        isPending={pending}
        isDisabled={isDisabled}
        onPress={formId ? undefined : onSubmit}
      >
        {submitLabel}
      </Button>
    </>
  )
}
