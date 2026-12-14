/** Type-only Electron update declarations shared by the settings UI and Desktop compatibility checks. */

/** Classified failure copy selected by the Web locale without exposing raw updater diagnostics. */
export type DesktopUpdateFailureKind =
  | 'configuration'
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'download-space'
  | 'download-permission'
  | 'download-busy'
  | 'install'
  | 'install-network'
  | 'stop-failed'
  | 'tasks-changed'
  | 'tasks-unavailable'
  | 'fullscreen-timeout'

/** Public semantic preload fields consumed by the settings row. */
export interface DesktopUpdatePresentation {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'error'
  readonly version?: string
  readonly percent?: number
  readonly failure?: DesktopUpdateFailureKind
  readonly configurationError?: DesktopChannelState['error']
}

/** Optional carrier API; it cannot select artifacts or authorize installation. */
export interface DesktopUpdateBridge {
  readonly channels?: DesktopChannelBridge
  status(): Promise<DesktopUpdatePresentation>
  open(): Promise<void>
  subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
}

/** Shared carrier status for the account row and collapsed sidebar badge. */
export interface DesktopUpdateView {
  readonly presentation?: DesktopUpdatePresentation
  readonly failed: boolean
  readonly opening: boolean
}

/** Shell-owned channel choices exposed through the isolated preload. */
export type DesktopUpdateChannel = 'nightly' | 'stable'

/** Current runtime selection and application status; failure never implies a successful switch. */
export interface DesktopChannelState {
  readonly channel: DesktopUpdateChannel | null
  readonly unlocked: boolean
  readonly changing: boolean
  readonly error?: 'read' | 'format' | 'channel' | 'cleanup'
}

/** Outcome of one UI action; failures are not global updater state. */
export type DesktopChannelChangeResult =
  | { readonly kind: 'applied' | 'unchanged'; readonly state: DesktopChannelState }
  | { readonly kind: 'failed'; readonly state: DesktopChannelState; readonly reason: 'save' | 'format' | 'permission' | 'apply' | 'uncertain' }

/** UI choices persist in the shell configuration, independently of Host settings. */
export interface DesktopChannelBridge {
  /** @returns Current shell selection and application status, without reading disk again. */
  get(): Promise<DesktopChannelState>
  /**
   * @param channel - Explicit user choice to persist and apply.
   * @returns The resulting selection or failure; it does not authorize installation.
   */
  set(channel: DesktopUpdateChannel): Promise<DesktopChannelChangeResult>
  /**
   * @param listener - Receives changes made from any Desktop window.
   * @returns Removes this window's subscription.
   */
  subscribe(listener: (state: DesktopChannelState) => void): () => void
}

/** Reactive connection posture of the Nimi Desktop Host bridge. */
export type NimiDesktopConnectionStatus = 'connecting' | 'signed-out' | 'unavailable' | 'ready'

/** Reactive Nimi session & Runtime state published by Electron main to the renderer. */
export interface NimiDesktopState {
  readonly status: NimiDesktopConnectionStatus
  readonly appId: 'ai.nimi.dsh'
  readonly errorCode?: string
}

/** Nimi Home navigation targets opened via canonical Desktop Open intents. */
export type NimiDesktopHomeSection = 'account' | 'apps' | 'integrations'

/** Opens the account page or a specific model slot in the desktop Nimi Center. */
export type NimiDesktopSettingsTarget = 'account' | 'main' | 'transcribe' | 'speech'

/** One granted integration operation exposed in the Settings Integrations view. */
export interface NimiDesktopIntegrationOperationView {
  readonly name: string
  readonly displayName?: string
  readonly description: string
  readonly effect: string
}

/** One Home-granted integration target projected without credentials. */
export interface NimiDesktopIntegrationTargetView {
  readonly targetRef: string
  readonly integrationId: string
  readonly displayName: string
  readonly accountLabel: string
  readonly kind: string
  readonly available: boolean
  readonly permittedOperations: readonly string[]
  readonly operations: readonly NimiDesktopIntegrationOperationView[]
}

/** Result of importing a `nimi.home-chat.v1` handoff JSON file into DSH. */
export interface NimiDesktopHomeChatImportResult {
  readonly sessionId: string
  readonly title: string
  readonly importedMessages: number
  readonly draft?: string
  readonly deduplicated: boolean
}

/** Typed preload bridge exposed at `window.dshDesktop.nimi` in Nimi-managed Desktop. */
export interface NimiDesktopBridge {
  getState(): Promise<NimiDesktopState>
  subscribeState(listener: (state: NimiDesktopState) => void): () => void
  recheckSession(): Promise<NimiDesktopState>
  openHome(section?: NimiDesktopHomeSection): Promise<void>
  openSettings(target: NimiDesktopSettingsTarget): Promise<void>
  adoptLatestRevision?(slotId?: string): Promise<void>
  readonly integrations: {
    listCatalog(): Promise<readonly NimiDesktopIntegrationTargetView[]>
  }
  importHomeChat(sourceJson: string): Promise<NimiDesktopHomeChatImportResult>
  subscribeOpenSession?(listener: (sessionId: string) => void): () => void
}
