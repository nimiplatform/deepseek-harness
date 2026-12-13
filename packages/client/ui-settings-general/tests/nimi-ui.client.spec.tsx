// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { allowAllAccess, bindSnapshotSelector, contextMenuHook, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { en } from '../src/client/locales.ts'
import { NimiAccountSection } from '../src/client/NimiAccountSection.tsx'
import { NimiModelsSection } from '../src/client/NimiModelsSection.tsx'
import { NimiIntegrationsSection } from '../src/client/NimiIntegrationsSection.tsx'
import { NimiAccessGateOverlay } from '../src/client/NimiAccessGateOverlay.tsx'
import type { NimiDesktopState } from '../src/types.ts'

afterEach(() => { cleanup() })

const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })
const unusedHook = (() => { throw new Error('unused') }) as never
const useSessionStatus: GlobalStandardProps['useSessionStatus'] = selector => selector(new Map())

const kit = {
  useSessions: unusedHook,
  useSessionStatus,
  usePanelInfo,
  useSessionRetainInfo: () => undefined,
  useResource,
  useWorkspaces: unusedHook,
  ...allowAllAccess, ...responsiveHooks(), ...themeHooks(),
  useContextMenu: contextMenuHook(),
}

const t = ((key: string, params?: Record<string, string>) => {
  let copy = (en as Record<string, string>)[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) copy = copy.replace(`{${k}}`, v)
  }
  return copy
}) as never

describe('Desktop workspace and model access', () => {
  it('isolates the old workspace through a recheck and releases only its own locks on ready', async () => {
    const store = createSnapshotStore<NimiDesktopState>({ status: 'connecting', appId: 'ai.nimi.dsh' })
    const change = (status: NimiDesktopState['status']) => {
      act(() => { store.set({ status, appId: 'ai.nimi.dsh' }) })
    }
    const { container, unmount } = render(
      <>
        <button type="button">Previous workspace</button>
        <NimiAccessGateOverlay
          {...kit}
          t={t}
          useNimiState={bindSnapshotSelector(store)}
          openHome={vi.fn(async () => {})}
          recheck={vi.fn(async () => store.getSnapshot())}
        />
      </>,
    )
    const previous = screen.getByText('Previous workspace')
    previous.focus()
    expect(container.hasAttribute('inert')).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    change('ready')
    const locked = document.createElement('div')
    locked.setAttribute('inert', '')
    const portal = document.createElement('div')
    document.body.append(locked)
    try {
      change('signed-out')
      expect(container.hasAttribute('inert')).toBe(true)
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
      change('connecting')
      expect(screen.getByRole('dialog').getAttribute('aria-busy')).toBe('true')
      expect(container.hasAttribute('inert')).toBe(true)
      document.body.append(portal)
      await waitFor(() => expect(portal.hasAttribute('inert')).toBe(true))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(container.hasAttribute('inert')).toBe(true)
      change('unavailable')
      expect(screen.getByText(en['nimi.gate.unavailableDescription'])).toBeTruthy()
      change('connecting')
      change('ready')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(container.hasAttribute('inert')).toBe(false)
      expect(portal.hasAttribute('inert')).toBe(false)
      expect(locked.hasAttribute('inert')).toBe(true)
      change('signed-out')
      unmount()
      expect(portal.hasAttribute('inert')).toBe(false)
    } finally {
      locked.remove()
      portal.remove()
    }
  })

  it('offers Recheck and Open Home after losing access', async () => {
    const store = createSnapshotStore<NimiDesktopState>({
      status: 'signed-out',
      appId: 'ai.nimi.dsh',
      errorCode: 'session-invalid',
    })
    const openHome = vi.fn(async () => {})
    const recheck = vi.fn().mockRejectedValue(new Error('internal diagnostics'))

    render(
      <NimiAccessGateOverlay
        {...kit}
        t={t}
        useNimiState={bindSnapshotSelector(store)}
        openHome={openHome}
        recheck={recheck}
      />,
    )

    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByText(en['nimi.gate.signedOutDescription'])).toBeTruthy()
    expect(screen.queryByText('session-invalid')).toBeNull()
    fireEvent.click(screen.getByText(en['nimi.action.openHome']))
    expect(openHome).toHaveBeenCalledWith('account')
    fireEvent.click(screen.getByText(en['nimi.action.recheck']))
    expect((await screen.findByRole('alert')).textContent).toBe(en['nimi.action.recheckError'])
    expect(recheck).toHaveBeenCalledOnce()
  })

  it('renders NimiAccountSection and imports nimi.home-chat.v1 JSON into a session', async () => {
    const openAccount = vi.fn(async () => {})
    const openPermissions = vi.fn(async () => {})
    const importHomeChat = vi.fn(async () => ({
      sessionId: 'sess-9',
      title: 'Imported Chat',
      importedMessages: 3,
      draft: 'Continue here',
      deduplicated: false,
    }))
    const openSession = vi.fn()
    const close = vi.fn()

    render(
      <NimiAccountSection
        {...kit}
        t={t}
        close={close}
        openAccount={openAccount}
        openPermissions={openPermissions}
        importHomeChat={importHomeChat}
        openSession={openSession}
      />,
    )

    fireEvent.click(screen.getByText(en['nimi.action.openAccount']))
    fireEvent.click(screen.getByText(en['nimi.action.openHomePermissions']))
    expect(openAccount).toHaveBeenCalledOnce()
    expect(openPermissions).toHaveBeenCalledOnce()
    expect(screen.queryByText(en['nimi.action.recheck'])).toBeNull()
    const picker = document.querySelector('input[type="file"]')!
    const unreadable = { text: async () => { throw new Error('unreadable') } }
    fireEvent.change(picker, { target: { files: [unreadable] } })
    expect((await screen.findByRole('alert')).textContent).toBe(en['nimi.import.error'])
    expect(importHomeChat).not.toHaveBeenCalled()
    const textarea = screen.getByLabelText(en['nimi.import.jsonLabel'])
    fireEvent.change(textarea, { target: { value: '{"format":"nimi.home-chat.v1","messages":[]}' } })
    fireEvent.click(screen.getByText(en['nimi.import.submit']))

    await waitFor(() => expect(screen.getByText(/Imported "Imported Chat"/)).toBeTruthy())
    fireEvent.click(screen.getByText(en['nimi.import.openSession']))
    expect(openSession).toHaveBeenCalledWith('sess-9')
    expect(close).toHaveBeenCalledOnce()
  })

  it('opens the requested Center section without adopting a model change until requested', async () => {
    const openNimiSettings = vi.fn(async () => {})
    const adoptLatestRevision = vi.fn(async () => {})
    render(
      <NimiModelsSection
        {...kit}
        t={t}
        close={() => {}}
        openNimiSettings={openNimiSettings}
        adoptLatestRevision={adoptLatestRevision}
      />,
    )
    fireEvent.click(screen.getByText(en['nimi.open']))
    fireEvent.click(screen.getByText(en['nimi.models.transcribe']))
    fireEvent.click(screen.getByText(en['nimi.models.speech']))
    expect(openNimiSettings.mock.calls).toEqual([['main'], ['transcribe'], ['speech']])
    expect(adoptLatestRevision).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(en['nimi.models.adoptRevision']))
    expect(await screen.findByRole('status')).toBeTruthy()
    expect(adoptLatestRevision).toHaveBeenCalledWith('main')
    openNimiSettings.mockRejectedValueOnce(new Error('unavailable'))
    fireEvent.click(screen.getByText(en['nimi.open']))
    expect((await screen.findByRole('alert')).textContent).toBe(en['nimi.settingsError'])
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('renders NimiIntegrationsSection listing read and write operations', async () => {
    const listCatalog = vi.fn(async () => [{
      targetRef: 't-1',
      integrationId: 'im.telegram',
      displayName: 'Telegram Bot',
      accountLabel: '@nimi',
      kind: 'connection',
      available: true,
      permittedOperations: ['messages.list', 'messages.send'],
      operations: [
        { name: 'messages.list', displayName: 'List messages', description: 'Read inbox', effect: 'read' },
        { name: 'messages.send', displayName: 'Send message', description: 'Post reply', effect: 'write' },
      ],
    }])
    const openHome = vi.fn(async () => {})

    render(
      <NimiIntegrationsSection
        {...kit}
        t={t}
        close={() => {}}
        listCatalog={listCatalog}
        openHome={openHome}
      />,
    )

    await waitFor(() => expect(screen.getByText('Telegram Bot')).toBeTruthy())
    expect(screen.getByText('List messages')).toBeTruthy()
    expect(screen.getByText('Send message')).toBeTruthy()
    expect(screen.getByText(en['nimi.integrations.effectRead'])).toBeTruthy()
    expect(screen.getByText(en['nimi.integrations.effectWrite'])).toBeTruthy()

    fireEvent.click(screen.getByText(en['nimi.integrations.manageInHome']))
    expect(openHome).toHaveBeenCalledWith('integrations')
  })
})
