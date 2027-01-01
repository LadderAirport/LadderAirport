import { useEffect, useState, type ReactNode } from 'react'
import { AlertDialog, Button } from '@heroui/react'

/**
 * Promise based confirmation built on HeroUI AlertDialog.
 *
 *   if (await confirm({ title: '删除节点', body: '…', action: '删除', danger: true })) { … }
 */
export type ConfirmOptions = {
  title: string
  body?: ReactNode
  /** Verb on the confirm button, e.g. "删除". */
  action: string
  danger?: boolean
}

type Request = ConfirmOptions & { resolve: (ok: boolean) => void }

let push: ((req: Request) => void) | null = null

export function confirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (!push) {
      resolve(window.confirm(options.title))
      return
    }
    push({ ...options, resolve })
  })
}

/** Mount once near the app root. */
export function ConfirmHost() {
  const [req, setReq] = useState<Request | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    push = (next) => {
      setReq(next)
      setOpen(true)
    }
    return () => {
      push = null
    }
  }, [])

  const settle = (ok: boolean) => {
    req?.resolve(ok)
    setOpen(false)
  }

  return (
    <AlertDialog.Backdrop isOpen={open} onOpenChange={(next) => !next && settle(false)} isDismissable>
      <AlertDialog.Container size="sm">
        <AlertDialog.Dialog>
          <AlertDialog.Header>
            <AlertDialog.Icon status={req?.danger ? 'danger' : 'accent'} />
            <AlertDialog.Heading>{req?.title}</AlertDialog.Heading>
          </AlertDialog.Header>
          {req?.body && <AlertDialog.Body>{req.body}</AlertDialog.Body>}
          <AlertDialog.Footer>
            <Button variant="tertiary" onPress={() => settle(false)}>
              取消
            </Button>
            <Button variant={req?.danger ? 'danger' : 'primary'} onPress={() => settle(true)}>
              {req?.action}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  )
}
