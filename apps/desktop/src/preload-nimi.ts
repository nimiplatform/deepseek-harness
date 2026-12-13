import { contextBridge, ipcRenderer } from 'electron'
import { installNimiElectronRuntimeBridge } from '@nimiplatform/kit/shell/electron/preload-cjs'
import { DESKTOP_IPC, type NimiDesktopSettingsTarget } from './ipc.ts'

installNimiElectronRuntimeBridge({ contextBridge, ipcRenderer })

contextBridge.exposeInMainWorld('dshNimiSettings', {
  subscribe(receive: (target: NimiDesktopSettingsTarget) => void) {
    const handler = (_event: Electron.IpcRendererEvent, target: NimiDesktopSettingsTarget) => receive(target)
    ipcRenderer.on(DESKTOP_IPC.nimiCenterTarget, handler)
    return () => { ipcRenderer.off(DESKTOP_IPC.nimiCenterTarget, handler) }
  },
  slotChanged: () => ipcRenderer.invoke(DESKTOP_IPC.nimiSlotChanged),
})

// The settings surface and Kit share English and Chinese. Keep the document
// language in sync with the workspace while the user edits a configuration.
ipcRenderer.on(DESKTOP_IPC.localeChanged, (_event, locale: string) => {
  const language = locale === 'zh-CN' ? 'zh' : 'en'
  if (!document.documentElement || document.documentElement.lang === language) return
  document.documentElement.lang = language
  window.dispatchEvent(new Event('languagechange'))
})
