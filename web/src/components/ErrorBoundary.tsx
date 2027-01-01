import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Alert, Button } from '@heroui/react'

/** Keeps a render crash from blanking the whole panel. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <main className="flex min-h-screen items-center justify-center bg-background p-6">
        <Alert status="danger" className="max-w-lg">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>页面出错了</Alert.Title>
            <Alert.Description className="break-all font-mono text-xs">{this.state.error.message}</Alert.Description>
          </Alert.Content>
          <Button size="sm" variant="danger-soft" onPress={() => window.location.reload()}>
            重新加载
          </Button>
        </Alert>
      </main>
    )
  }
}
