import type { FileSaveResult } from '@deepseek-ai/dsh-client-ui-file-actions/types'
/** Origin-scoped boot, native file selection, Nimi settings, and update presentation. */

import type { DesktopChannelState, DesktopChannelChangeResult } from '@deepseek-ai/dsh-client-ui-settings-general/types'
import type { DesktopShortcutInput, ShortcutConfigSnapshot, ShortcutSaveResult } from '@deepseek-ai/dsh-client-shortcuts/protocol'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  DESKTOP_IPC,
  SCHEME,
  type DesktopUpdatePresentation,
  type DshDesktopProductApi,
  type NimiDesktopAccount,
  type NimiDesktopAiConfigOptionsQuery,
  type NimiDesktopAiConfigOptionsResult,
  type NimiDesktopAiConfigQuery,
  type NimiDesktopAiConfigSnapshot,
  type NimiDesktopBridge,
  type NimiDesktopHomeChatImportResult,
  type NimiDesktopHomeSection,
  type NimiDesktopIntegrationTargetView,
  type NimiDesktopState,
} from './ipc.ts'
import { PLATFORM_IPC } from './platform-ipc.ts'
import { markDocumentPlatform, syncWindowFullscreen } from './preload-platform.ts'
import { syncNativeTheme } from './preload-theme.ts'
import { syncWindowsAppearance } from './preload-windows.ts'
import { installMandatoryUpdateOverlay } from './preload-mandatory-overlay.ts'
import { createDesktopBrowserBridge } from './preload-browser.ts'
import type { FileDragHandle } from '@deepseek-ai/dsh-util-file-drag'
import { createSharedTextureClientExport } from './shared-texture/preload.ts'

function createUpdateBridge(): NonNullable<DshDesktopProductApi['updates']> {
  return {
    channels: {
      get: () => ipcRenderer.invoke(DESKTOP_IPC.updatesChannelGet) as Promise<DesktopChannelState>,
      set: channel => ipcRenderer.invoke(DESKTOP_IPC.updatesChannelSet, channel) as Promise<DesktopChannelChangeResult>,
      subscribe(listener) {
        const handle = (_event: Electron.IpcRendererEvent, state: DesktopChannelState): void => { listener(state) }
        ipcRenderer.on(DESKTOP_IPC.updatesChannelChanged, handle)
        return () => { ipcRenderer.off(DESKTOP_IPC.updatesChannelChanged, handle) }
      },
    },
    status: () => ipcRenderer.invoke(DESKTOP_IPC.updatesStatus) as Promise<DesktopUpdatePresentation>,
    open: () => ipcRenderer.invoke(DESKTOP_IPC.updatesOpen) as Promise<void>,
    subscribe(listener) {
      const handle = (_event: Electron.IpcRendererEvent, state: DesktopUpdatePresentation): void => { listener(state) }
      ipcRenderer.on(DESKTOP_IPC.updatesPresentation, handle)
      return () => { ipcRenderer.off(DESKTOP_IPC.updatesPresentation, handle) }
    },
  }
}

async function readLocalAppAccount(): Promise<NimiDesktopAccount | undefined> {
  try {
    const response = await ipcRenderer.invoke('nimi:runtime:invoke', {
      command: 'nimi.shell.localApp.sessionStatus',
      payload: {},
    }) as {
      ok?: boolean
      value?: { currentUser?: { state?: string; value?: { displayName?: string; handle?: string } | null } }
    } | undefined
    const user = response?.ok === true && response.value?.currentUser?.state === 'ready'
      ? response.value.currentUser.value
      : undefined
    if (!user) return undefined
    const displayName = typeof user.displayName === 'string' && user.displayName.trim() ? user.displayName.trim() : undefined
    const handle = typeof user.handle === 'string' && user.handle.trim() ? user.handle.trim() : undefined
    if (!displayName && !handle) return undefined
    return { ...(displayName ? { displayName } : {}), ...(handle ? { handle } : {}) }
  } catch {
    return undefined
  }
}

async function enrichNimiState(state: NimiDesktopState): Promise<NimiDesktopState> {
  if (!state || state.status !== 'ready' || state.account !== undefined) return state
  const account = await readLocalAppAccount()
  return account ? { ...state, account } : state
}

function createNimiBridge(): NimiDesktopBridge {
  const stopBootGate = installNimiPrebootGate()
  return {
    getState: async () => {
      const state = await ipcRenderer.invoke(DESKTOP_IPC.nimiStateGet) as NimiDesktopState
      return enrichNimiState(state)
    },
    subscribeState(listener) {
      // An account lookup started before sign-out must not reopen the workspace.
      let revision = 0
      const handle = (_event: Electron.IpcRendererEvent, state: NimiDesktopState): void => {
        const current = ++revision
        if (state.status === 'ready' && state.account === undefined) {
          void enrichNimiState(state).then((next) => {
            if (current === revision) listener(next)
          })
        } else {
          listener(state)
        }
      }
      ipcRenderer.on(DESKTOP_IPC.nimiStateChanged, handle)
      stopBootGate()
      return () => {
        revision++
        ipcRenderer.off(DESKTOP_IPC.nimiStateChanged, handle)
      }
    },
    recheckSession: async () => {
      const state = await ipcRenderer.invoke(DESKTOP_IPC.nimiRecheck) as NimiDesktopState
      return enrichNimiState(state)
    },
    openHome: (section?: NimiDesktopHomeSection) => ipcRenderer.invoke(DESKTOP_IPC.nimiOpenHome, section) as Promise<void>,
    openSettings: () => ipcRenderer.invoke(DESKTOP_IPC.nimiSettings) as Promise<void>,
    adoptLatestRevision: (configRef?: string) => ipcRenderer.invoke(DESKTOP_IPC.nimiAdoptRevision, configRef) as Promise<void>,
    aiConfig: {
      get: (query?: NimiDesktopAiConfigQuery) =>
        ipcRenderer.invoke(DESKTOP_IPC.nimiAiConfigGet, query) as Promise<NimiDesktopAiConfigSnapshot>,
      listOptions: (query: NimiDesktopAiConfigOptionsQuery) =>
        ipcRenderer.invoke(DESKTOP_IPC.nimiAiConfigListOptions, query) as Promise<NimiDesktopAiConfigOptionsResult>,
    },
    integrations: {
      listCatalog: () => ipcRenderer.invoke(DESKTOP_IPC.nimiIntegrationsList) as Promise<readonly NimiDesktopIntegrationTargetView[]>,
    },
    importHomeChat: (sourceJson: string) =>
      ipcRenderer.invoke(DESKTOP_IPC.nimiImportHomeChat, sourceJson) as Promise<NimiDesktopHomeChatImportResult>,
    subscribeOpenSession(listener) {
      const handle = (_event: Electron.IpcRendererEvent, sessionId: string): void => {
        if (typeof sessionId === 'string' && sessionId.length > 0) listener(sessionId)
      }
      ipcRenderer.on(DESKTOP_IPC.nimiOpenSession, handle)
      return () => { ipcRenderer.off(DESKTOP_IPC.nimiOpenSession, handle) }
    },
    subscribeOpenSettings(listener) {
      const handle = (_event: Electron.IpcRendererEvent, section?: string): void => {
        listener(typeof section === 'string' && section.length > 0 ? section : undefined)
      }
      ipcRenderer.on(DESKTOP_IPC.nimiOpenSettings, handle)
      return () => { ipcRenderer.off(DESKTOP_IPC.nimiOpenSettings, handle) }
    },
  }
}

/**
 * Workspace boot waits for access. Hand the prompt to the client as soon as
 * it subscribes so a later session change only creates one dialog.
 */
function installNimiPrebootGate(): () => void {
  const GATE_ID = 'dsh-nimi-preboot-gate'
  const removeGate = (): void => {
    document.getElementById(GATE_ID)?.remove()
  }
  const renderGate = (state: NimiDesktopState): void => {
    if (!document.body) return
    if (state.status !== 'signed-out' && state.status !== 'unavailable') {
      removeGate()
      return
    }
    const isZh = (document.documentElement?.lang || navigator.language || '').toLowerCase().startsWith('zh')
    const dark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches
    let host = document.getElementById(GATE_ID)
    if (!host) {
      host = document.createElement('div')
      host.id = GATE_ID
      host.setAttribute('role', 'dialog')
      host.setAttribute('aria-modal', 'true')
      document.body.append(host)
    }
    host.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:99999', 'display:flex', 'align-items:center', 'justify-content:center',
      'padding:24px', `background:${dark ? '#111215' : '#f8f9fb'}`, `color:${dark ? '#f3f4f6' : '#111827'}`,
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
    ].join(';')
    const title = state.status === 'signed-out'
      ? (isZh ? '请通过 Nimi Home 登录' : 'Sign in with Nimi Home')
      : (isZh ? '暂时无法打开工作区' : 'Workspace unavailable')
    const description = state.status === 'signed-out'
      ? (isZh ? '登录后，回到这里重新检查即可打开工作区。' : 'After signing in, recheck access here to open your workspace.')
      : (isZh ? '请打开电脑上的 Nimi Home，检查此应用的权限。' : 'Open Nimi Home on your PC and check access for this app.')

    const card = document.createElement('div')
    card.style.cssText = [
      'width:100%', 'max-width:420px', 'padding:28px', 'border-radius:16px',
      `background:${dark ? '#1b1d22' : '#ffffff'}`,
      `border:1px solid ${dark ? 'rgba(255,255,255,0.1)' : 'rgba(15,23,42,0.1)'}`,
      'box-shadow:0 20px 50px rgba(0,0,0,0.22)', 'display:flex', 'flex-direction:column', 'gap:14px',
    ].join(';')

    const heading = document.createElement('h1')
    heading.textContent = title
    heading.style.cssText = 'margin:0;font-size:20px;line-height:28px;font-weight:600;'

    const body = document.createElement('p')
    body.textContent = description
    body.style.cssText = `margin:0;font-size:14px;line-height:22px;color:${dark ? '#cbd5e1' : '#4b5563'};`

    host.setAttribute('aria-label', title)
    card.append(heading, body)

    const actions = document.createElement('div')
    actions.style.cssText = 'display:flex;gap:10px;margin-top:6px;flex-wrap:wrap;'

    const openBtn = document.createElement('button')
    openBtn.type = 'button'
    openBtn.textContent = isZh ? '打开 Nimi Home' : 'Open Nimi Home'
    openBtn.style.cssText = 'flex:1;min-width:140px;height:38px;padding:0 16px;border:0;border-radius:10px;font-size:14px;font-weight:500;cursor:pointer;background:#2563eb;color:#ffffff;'
    openBtn.addEventListener('click', () => {
      void ipcRenderer.invoke(DESKTOP_IPC.nimiOpenHome, state.status === 'signed-out' ? 'account' : 'apps').catch(() => {
        body.textContent = isZh ? '无法打开 Nimi Home，请手动打开后重试。' : 'Open Nimi Home manually and try again.'
      })
    })

    const recheckBtn = document.createElement('button')
    recheckBtn.type = 'button'
    recheckBtn.textContent = isZh ? '重新检查访问' : 'Recheck access'
    recheckBtn.style.cssText = `flex:1;min-width:140px;height:38px;padding:0 16px;border:1px solid ${dark ? 'rgba(255,255,255,0.18)' : 'rgba(15,23,42,0.16)'};border-radius:10px;font-size:14px;font-weight:500;cursor:pointer;background:transparent;color:${dark ? '#f3f4f6' : '#111827'};`
    recheckBtn.addEventListener('click', () => {
      recheckBtn.disabled = true
      void ipcRenderer.invoke(DESKTOP_IPC.nimiRecheck).catch(() => {
        body.textContent = isZh ? '未能确认访问权限，请打开 Nimi Home 后重试。' : 'Could not check access. Open Nimi Home and try again.'
      }).finally(() => { recheckBtn.disabled = false })
    })

    actions.append(openBtn, recheckBtn)
    card.append(actions)
    host.replaceChildren(card)
  }

  const pending = new AbortController()
  const handle = (_event: Electron.IpcRendererEvent, state: NimiDesktopState): void => {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => { renderGate(state) }, { once: true, signal: pending.signal })
    } else {
      renderGate(state)
    }
  }
  ipcRenderer.on(DESKTOP_IPC.nimiStateChanged, handle)
  return () => {
    pending.abort()
    ipcRenderer.off(DESKTOP_IPC.nimiStateChanged, handle)
    removeGate()
  }
}

function createProductApi(): DshDesktopProductApi {
  return {
    protocolVersion: 1,
    ...(process.argv.includes('--nimi-managed')
      ? { nimi: createNimiBridge() }
      : { updates: createUpdateBridge() }),
    fileActions: {
      save: request => ipcRenderer.invoke(DESKTOP_IPC.fileSave, request) as Promise<FileSaveResult>,
      readClipboardImage: url => ipcRenderer.invoke(DESKTOP_IPC.clipboardImageRead, url) as
        Promise<{ bytes: Uint8Array; mediaType: string }>,
    },
    browser: createDesktopBrowserBridge(),
    fileDrag: {
      prepare: (source, requestId) => ipcRenderer.invoke(DESKTOP_IPC.fileDragPrepare, source, requestId) as
        Promise<FileDragHandle | undefined>,
      cancel: (requestId) => { void ipcRenderer.invoke(DESKTOP_IPC.fileDragCancel, requestId).catch((_error: unknown) => {
        // Main-process shutdown cancels any remaining preparations.
      }) },
      start: handle => ipcRenderer.invoke(DESKTOP_IPC.fileDragStart, handle) as Promise<boolean>,
      release: (handle) => { void ipcRenderer.invoke(DESKTOP_IPC.fileDragRelease, handle).catch((_error: unknown) => {
        // Main-process shutdown also releases every prepared file.
      }) },
    },
    deviceInfo: () => ipcRenderer.invoke(DESKTOP_IPC.deviceInfo) as Promise<string>,
    keyboard: {
      closeWindow: revision => ipcRenderer.invoke(DESKTOP_IPC.shortcutsCloseWindow, revision) as Promise<void>,
      subscribe: (listener) => {
        const handle = (_event: Electron.IpcRendererEvent, input: DesktopShortcutInput): void => {
          if (input.kind === 'iframe') {
            const element = document.activeElement
            if (!(element instanceof HTMLIFrameElement) || !element.isConnected
              || !element.matches('iframe[data-sidebar-browser-frame], iframe[data-html-preview]')) return
            if (input.frameName === '' || element.name !== input.frameName) return
          }
          if (input.kind === 'webview') {
            const element = document.activeElement
            if (element?.matches('webview[data-sidebar-browser-frame]') !== true || !element.isConnected
              || input.frameName === '' || element.getAttribute('name') !== input.frameName) return
          }
          listener(input)
        }
        ipcRenderer.on(DESKTOP_IPC.shortcutsInput, handle)
        return () => { ipcRenderer.off(DESKTOP_IPC.shortcutsInput, handle) }
      },
    },
    shortcuts: {
      get: definitions => ipcRenderer.invoke(DESKTOP_IPC.shortcutsGet, definitions) as Promise<ShortcutConfigSnapshot>,
      edit: (edit, revision) => ipcRenderer.invoke(DESKTOP_IPC.shortcutsEdit, edit, revision) as Promise<ShortcutSaveResult>,
      recording: active => ipcRenderer.invoke(DESKTOP_IPC.shortcutsRecording, active) as Promise<void>,
      subscribe(listener) {
        const handle = (_event: Electron.IpcRendererEvent, snapshot: ShortcutConfigSnapshot): void => { listener(snapshot) }
        ipcRenderer.on(DESKTOP_IPC.shortcutsChanged, handle)
        return () => { ipcRenderer.off(DESKTOP_IPC.shortcutsChanged, handle) }
      },
    },
    textures: createSharedTextureClientExport(ipcRenderer),
  }
}

if (location.protocol === `${SCHEME}:` && location.hostname === 'app') {
  // Chromium commits about:blank without Electron's cancellable navigation events.
  navigation.addEventListener('navigate', (event) => {
    if (new URL(event.destination.url).protocol === 'about:') event.preventDefault()
  })
  contextBridge.exposeInMainWorld('dshOnboarding', {
    hasApiKey: () => ipcRenderer.invoke(DESKTOP_IPC.onboardingApiKey) as Promise<boolean>,
    setActive: (active: boolean) => { ipcRenderer.send(DESKTOP_IPC.onboardingActive, active) },
  })
  ipcRenderer.on(DESKTOP_IPC.enterWorkspace, () => {
    const body = document.body
    const previous = body.getAttribute('tabindex')
    body.tabIndex = -1
    body.focus({ preventScroll: true })
    if (previous === null) body.removeAttribute('tabindex')
    else body.setAttribute('tabindex', previous)
  })
  syncWindowsAppearance()
  if (process.platform === 'win32') installMandatoryUpdateOverlay()
  contextBridge.exposeInMainWorld('__DSH_DIRECTORY_PICKER__', {
    pick: () => ipcRenderer.invoke(DESKTOP_IPC.directoryPick) as Promise<string | null>,
  })
  // The composer cites dropped, picked, and pasted files and folders that
  // have a real path as `@path` references instead of uploading them; a
  // File without one (pasted bytes) answers '' and uploads as before.
  contextBridge.exposeInMainWorld('__DSH_HOST_PATHS__', {
    pathFor: (file: File) => webUtils.getPathForFile(file),
  })
  contextBridge.exposeInMainWorld('dshDesktopBoot', {
    ready: () => ipcRenderer.invoke(DESKTOP_IPC.boot) as Promise<unknown>,
    failed: (message: string) => ipcRenderer.invoke(DESKTOP_IPC.bootFailed, message) as Promise<void>,
  })
  contextBridge.exposeInMainWorld('dshPlatform', {
    open: (page: 'usage' | 'top-up', bounds: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke(PLATFORM_IPC.open, page, bounds),
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke(PLATFORM_IPC.bounds, bounds),
    close: () => ipcRenderer.invoke(PLATFORM_IPC.close),
  })
}

markDocumentPlatform()
syncWindowFullscreen()
syncNativeTheme()
// Main-process IPC also verifies the owning window and top frame.
contextBridge.exposeInMainWorld('dshDesktop', location.protocol === `${SCHEME}:` && location.hostname === 'app' && process.isMainFrame ? createProductApi() : { protocolVersion: 1 })

if (location.protocol === `${SCHEME}:` && location.hostname === 'app') {
  contextBridge.exposeInMainWorld('__DSH_LOCALE__', {
    read: () => ipcRenderer.invoke(DESKTOP_IPC.localeBootstrap),
    onChange: (locale: string) => { ipcRenderer.send(DESKTOP_IPC.localeChanged, locale) },
  })
}
