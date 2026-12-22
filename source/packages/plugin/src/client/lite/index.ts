/** Public assembly point for the Remote Lite page. */

import { createLiteApp, installLiteStyles } from './app.js'
import { RemoteLiteRuntime, type LiteDeps } from './runtime.js'

export interface RemoteLite {
  readonly runtime: RemoteLiteRuntime
  readonly Panel: () => unknown
  readonly Icon: (props: { size?: number }) => unknown
  readonly ToastHost: () => unknown
  dispose(): void
}

export function createRemoteLite(
  React: Parameters<typeof createLiteApp>[0],
  deps: LiteDeps,
  clientModuleId: string,
): RemoteLite {
  const runtime = new RemoteLiteRuntime(deps)
  const app = createLiteApp(React, runtime)
  const disposeStyles = installLiteStyles(clientModuleId)
  runtime.start()
  return {
    runtime,
    Panel: app.Panel,
    Icon: app.Icon,
    ToastHost: app.ToastHost,
    dispose: () => {
      disposeStyles()
      runtime.dispose()
    },
  }
}
