import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { NimiDesktopBridge, NimiDesktopState } from '../types.ts'

/** The access prompt and the account section observe the same desktop session. */
export class NimiDesktopSource {
  /** Latest host notification, shared by the workspace access gate and the account view. */
  readonly store = createSnapshotStore<NimiDesktopState>({ status: 'connecting', appId: 'ai.nimi.dsh' })
  private live = true
  private revision = 0
  private readonly unsubscribe: () => void

  constructor(private readonly bridge: NimiDesktopBridge) {
    this.unsubscribe = bridge.subscribeState((state) => {
      this.revision++
      this.store.set(state)
    })
    void bridge.getState().then((state) => {
      if (this.live && this.revision === 0) this.store.set(state)
    }, () => {
      if (this.live && this.revision === 0) this.store.set({ status: 'unavailable', appId: 'ai.nimi.dsh' })
    })
  }

  /**
   * Ask the host to check access.
   * @returns The latest state, including any notification received while the check was pending.
   */
  async recheck(): Promise<NimiDesktopState> {
    const revision = ++this.revision
    const next = await this.bridge.recheckSession()
    if (this.live && revision === this.revision) this.store.set(next)
    return this.store.getSnapshot()
  }

  /** Release the subscription when the plugin is unloaded. */
  dispose(): void {
    this.live = false
    this.unsubscribe()
  }
}
