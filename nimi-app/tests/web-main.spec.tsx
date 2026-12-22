// @vitest-environment jsdom
import React, { act } from 'react'
import { expect, it, vi } from 'vitest'

const shell = vi.hoisted(() => ({
  bootstrap: {},
  snapshot: {
    revoked: true,
    pendingRevocation: false,
    issue: null,
    identity: { status: 'signed-in' },
    runtime: { status: 'disconnected' },
    view: null as { viewKey: string; scope: object | null } | null,
  },
}))

vi.mock('@nimiplatform/app-shell', () => ({
  getNimiShell: () => shell,
  waitForNimiShell: async () => shell,
}))

vi.mock('../src/remote/RemoteCompanionApp.js', () => ({
  RemoteCompanionApp: ({ connected }: { connected: boolean }) => <input disabled={!connected} />,
}))

it('gates the Web companion on mount, keeps drafts through a disconnect and retires private inputs', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  document.body.innerHTML = '<div id="root"></div>'
  const key = 'nimi-dsh-remote-input-session'
  localStorage.setItem(key, 'old receipt')
  await act(async () => { await import('../web/main.tsx') })
  const editor = () => document.querySelector('input')
  expect(editor()).toBeNull()
  expect(localStorage.getItem(key)).toBeNull()

  function publish(view: typeof shell.snapshot.view, revoked = false) {
    shell.snapshot = { ...shell.snapshot, view, revoked }
    act(() => { document.dispatchEvent(new Event('nimi:state-change')) })
  }

  publish({ viewKey: 'alice', scope: {} })
  const input = editor()!
  expect(input.disabled).toBe(false)
  input.value = 'private draft'
  localStorage.setItem(key, 'alice receipt')
  publish({ viewKey: 'alice', scope: null })
  expect(editor()).toBe(input)
  expect(input.disabled).toBe(true)
  publish({ viewKey: 'alice', scope: {} })
  expect(editor()?.value).toBe('private draft')
  expect(localStorage.getItem(key)).toBe('alice receipt')

  publish({ viewKey: 'bob', scope: {} })
  expect(editor()?.value).toBe('')
  expect(localStorage.getItem(key)).toBeNull()
  localStorage.setItem(key, 'bob receipt')
  publish(null, true)
  expect(editor()).toBeNull()
  expect(localStorage.getItem(key)).toBeNull()
  publish(null)
  expect(editor()).toBeNull()
  vi.unstubAllGlobals()
})
