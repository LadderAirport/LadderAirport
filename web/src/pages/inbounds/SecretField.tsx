import { useEffect, useState } from 'react'
import { Button, InputGroup, Label, TextField, toast } from '@heroui/react'
import { Check, Copy, Eye, EyeSlash } from '@gravity-ui/icons'
import { copyText } from '@/lib/clipboard'

/** Read-only secret: masked by default, with reveal and copy. */
export function SecretField({ label, value }: { label: string; value: string }) {
  const [visible, setVisible] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  return (
    <TextField isReadOnly fullWidth value={value}>
      <Label>{label}</Label>
      <InputGroup>
        <InputGroup.Input type={visible ? 'text' : 'password'} className="font-mono text-xs" />
        <InputGroup.Suffix className="gap-0 pe-1">
          <Button isIconOnly size="sm" variant="ghost" aria-label={visible ? '隐藏' : '显示'} onPress={() => setVisible(!visible)}>
            {visible ? <EyeSlash /> : <Eye />}
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={copied ? '已复制' : '复制'}
            onPress={() =>
              copyText(value).then(
                () => setCopied(true),
                () => toast.danger('复制失败，请手动选择文本'),
              )
            }
          >
            {copied ? <Check className="text-success" /> : <Copy />}
          </Button>
        </InputGroup.Suffix>
      </InputGroup>
    </TextField>
  )
}
