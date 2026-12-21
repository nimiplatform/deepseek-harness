// @vitest-environment jsdom
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  RemoteHarnessClient,
  sha256Text,
  type RemoteDecisionReview,
  type RemoteHistoryEntry,
  type RemoteProgressSnapshot,
  type RemoteSessionSummary,
  type RemoteWorkspaceFile,
} from '../../../nimi-app/src/remote/remote-client.ts'

// Share the workspace React instance when importing components from the nested nimi-app package.
const nimiAppRequire = createRequire(resolve(process.cwd(), 'nimi-app/package.json'))
vi.doMock(nimiAppRequire.resolve('react'), async () => await vi.importActual('react'))
const { RemoteCompanionApp } = await import('../../../nimi-app/src/remote/RemoteCompanionApp.tsx')

class MockRemoteHarnessClient extends RemoteHarnessClient {
  sessions: RemoteSessionSummary[] = []
  historyBySession = new Map<string, RemoteHistoryEntry[]>()
  progressBySession = new Map<string, RemoteProgressSnapshot>()
  filesBySession = new Map<string, RemoteWorkspaceFile[]>()
  progressCallbacks = new Map<string, (snap: RemoteProgressSnapshot) => void>()

  readonly listSessionsMock = vi.fn(async () => ({ sessions: this.sessions, nextOffset: null }))
  readonly getHistoryMock = vi.fn(async (sessionId: string) => ({
    sessionId,
    entries: this.historyBySession.get(sessionId) ?? [],
    nextCursor: null,
  }))
  readonly createSessionMock = vi.fn(async (_options?: { readonly requestId?: string }) => ({
    id: 'created-1',
    title: 'Created Session',
  }))
  readonly submitPromptMock = vi.fn(async (_sessionId: string, _text: string, requestId?: string) => ({
    requestId: requestId ?? '00000000-0000-4000-8000-000000000001',
  }))
  readonly inputStatusMock = vi.fn(async (_sessionId: string, requestId: string) => ({
    requestId,
    status: 'not-found' as 'not-found' | 'queued' | 'placed' | 'done' | 'unanswered',
  }))
  readonly readAnswerMock = vi.fn(async (_sessionId: string, requestId: string) => ({
    requestId,
    status: 'done' as const,
    text: 'Recovered answer',
  }))
  readonly stopInputMock = vi.fn(async (_sessionId: string, requestId: string) => ({
    requestId,
    outcome: 'settled' as 'not-found' | 'settled' | 'requested' | 'check-again',
  }))
  readonly reviewDecisionMock = vi.fn(async (): Promise<RemoteDecisionReview> => ({ state: 'none' }))
  readonly listFilesMock = vi.fn(async (sessionId: string) => ({
    items: this.filesBySession.get(sessionId) ?? [],
    nextOffset: null,
  }))

  override listSessions(offset?: number, signal?: AbortSignal) {
    void offset
    void signal
    return this.listSessionsMock()
  }

  override getHistory(sessionId: string, cursor?: number, limit?: number, signal?: AbortSignal) {
    void cursor
    void limit
    void signal
    return this.getHistoryMock(sessionId)
  }

  override createSession(options?: { readonly requestId?: string; readonly signal?: AbortSignal }) {
    return this.createSessionMock(options)
  }

  override submitPrompt(sessionId: string, text: string, requestId?: string, signal?: AbortSignal) {
    void signal
    return this.submitPromptMock(sessionId, text, requestId)
  }

  override inputStatus(sessionId: string, requestId: string, signal?: AbortSignal) {
    void signal
    return this.inputStatusMock(sessionId, requestId)
  }

  override readAnswer(sessionId: string, requestId: string, signal?: AbortSignal) {
    void signal
    return this.readAnswerMock(sessionId, requestId)
  }

  override stopInput(sessionId: string, requestId: string, signal?: AbortSignal) {
    void signal
    return this.stopInputMock(sessionId, requestId)
  }

  override reviewDecision(sessionId: string, signal?: AbortSignal) {
    void sessionId
    void signal
    return this.reviewDecisionMock()
  }

  override listFiles(sessionId: string, folder?: string, offset?: number, signal?: AbortSignal) {
    void folder
    void offset
    void signal
    return this.listFilesMock(sessionId)
  }

  override subscribeProgress(
    sessionId: string,
    onSnapshot: (snapshot: RemoteProgressSnapshot) => void,
    signal: AbortSignal,
  ): () => void {
    this.progressCallbacks.set(sessionId, onSnapshot)
    const initial = this.progressBySession.get(sessionId)
    if (initial && !signal.aborted) {
      queueMicrotask(() => {
        if (!signal.aborted) onSnapshot(initial)
      })
    }
    return () => {
      if (this.progressCallbacks.get(sessionId) === onSnapshot) {
        this.progressCallbacks.delete(sessionId)
      }
    }
  }
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe('RemoteCompanionApp continuity and idempotency', () => {
  it('switches cleanly without polling a missing session when reconnecting to a different PC instance', async () => {
    const client = new MockRemoteHarnessClient()
    client.sessions = [{ id: 'sess-pc-a', title: 'PC A Workspace' }]
    client.historyBySession.set('sess-pc-a', [{ id: 'm1', role: 'assistant', text: 'From PC A' }])

    const { rerender } = render(<RemoteCompanionApp connected language="en" client={client} />)
    await screen.findByText('From PC A')

    // PC goes offline; keep existing view and draft while offline.
    const textarea = screen.getByPlaceholderText('What should change in this workspace?')
    fireEvent.change(textarea, { target: { value: 'Unsent edit for A' } })
    rerender(<RemoteCompanionApp connected={false} language="en" client={client} />)
    expect(screen.getByRole('status').textContent).toContain('Desktop connection lost')
    expect((textarea as HTMLTextAreaElement).value).toBe('Unsent edit for A')

    // Reconnect hits a different PC instance that only owns sess-pc-b.
    client.getHistoryMock.mockClear()
    client.inputStatusMock.mockClear()
    client.sessions = [{ id: 'sess-pc-b', title: 'PC B Workspace' }]
    client.historyBySession.set('sess-pc-b', [{ id: 'm2', role: 'assistant', text: 'From PC B' }])

    rerender(<RemoteCompanionApp connected language="en" client={client} />)
    await screen.findByText('From PC B')

    expect(screen.queryByText('From PC A')).toBeNull()
    expect(client.getHistoryMock).not.toHaveBeenCalledWith('sess-pc-a')
    expect(client.inputStatusMock).not.toHaveBeenCalledWith('sess-pc-a', expect.anything())
    expect(client.submitPromptMock).not.toHaveBeenCalled()
  })

  it('recovers an uncertain offline submission on reconnect without replaying a duplicate task', async () => {
    const client = new MockRemoteHarnessClient()
    client.sessions = [{ id: 'sess-1', title: 'Release Task' }]
    client.historyBySession.set('sess-1', [])
    client.submitPromptMock.mockRejectedValueOnce(new Error('Tunnel disconnected mid-request'))

    const { rerender } = render(<RemoteCompanionApp connected language="en" client={client} />)
    await screen.findAllByText('Release Task')

    const textarea = screen.getByPlaceholderText('What should change in this workspace?')
    fireEvent.change(textarea, { target: { value: 'Deploy build' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await screen.findByRole('alert')
    expect(client.submitPromptMock).toHaveBeenCalledTimes(1)
    const sentRequestId = client.submitPromptMock.mock.calls[0]?.[2]
    expect(sentRequestId).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry last message' })).toBeTruthy()

    // PC goes offline, then comes back online having already completed that requestId.
    rerender(<RemoteCompanionApp connected={false} language="en" client={client} />)
    client.inputStatusMock.mockResolvedValueOnce({ requestId: sentRequestId!, status: 'done' })
    client.historyBySession.set('sess-1', [
      { id: 'u1', role: 'user', text: 'Deploy build' },
      { id: 'a1', role: 'assistant', text: 'Build deployed' },
    ])

    rerender(<RemoteCompanionApp connected language="en" client={client} />)
    await screen.findByText('Build deployed')

    expect(client.readAnswerMock).toHaveBeenCalledWith('sess-1', sentRequestId)
    await waitFor(() => {
      expect((screen.getByPlaceholderText('What should change in this workspace?') as HTMLTextAreaElement).value).toBe('')
    })
    expect(screen.queryByRole('button', { name: 'Retry last message' })).toBeNull()
    expect(client.submitPromptMock).toHaveBeenCalledTimes(1)

    const key = `nimi-dsh-remote-input-${await sha256Text('sess-1')}`
    const stored = JSON.parse(window.localStorage.getItem(key)!) as { accepted?: boolean; settled?: boolean }
    expect(stored).toMatchObject({ accepted: true, settled: true })
  })

  it('settles cleanly on stop-and-resume and preserves active runs when toggling workspace files', async () => {
    const client = new MockRemoteHarnessClient()
    client.sessions = [{ id: 'sess-stop', title: 'Active Run' }]
    client.historyBySession.set('sess-stop', [])
    client.progressBySession.set('sess-stop', { stage: 'generating', turn: 1, text: 'Working...', truncated: false })
    client.filesBySession.set('sess-stop', [{ name: 'README.md', ref: 'README.md', directory: false, size: 12 }])

    render(<RemoteCompanionApp connected language="en" client={client} />)
    await screen.findAllByText('Active Run')

    const textarea = screen.getByPlaceholderText('What should change in this workspace?')
    fireEvent.change(textarea, { target: { value: 'Run heavy analysis' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    })
    const firstRequestId = client.submitPromptMock.mock.calls[0]?.[2]
    expect(firstRequestId).toBeTruthy()

    // Toggling Workspace files must NOT drop activeRequestId or remove the Stop control.
    fireEvent.click(screen.getByRole('button', { name: 'Workspace files' }))
    await screen.findByText('README.md')
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()

    // Stop the active task; once settled, a subsequent prompt uses a fresh requestId without replaying.
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => {
      expect(client.stopInputMock).toHaveBeenCalledWith('sess-stop', firstRequestId)
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    })

    fireEvent.change(textarea, { target: { value: 'Follow-up after stop' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => {
      expect(client.submitPromptMock).toHaveBeenCalledTimes(2)
    })
    const secondRequestId = client.submitPromptMock.mock.calls[1]?.[2]
    expect(secondRequestId).not.toBe(firstRequestId)
  })

  it('prevents duplicate session creation on double-click and reuses the requestId on transient retry', async () => {
    const client = new MockRemoteHarnessClient()
    client.sessions = [{ id: 'sess-existing', title: 'Existing' }]
    const pendingCreate = Promise.withResolvers<{ id: string; title: string }>()
    client.createSessionMock
      .mockReturnValueOnce(pendingCreate.promise)
      .mockResolvedValueOnce({ id: 'sess-new', title: 'New Session' })

    render(<RemoteCompanionApp connected language="en" client={client} />)
    await screen.findAllByText('Existing')

    const newBtn = screen.getByRole('button', { name: '+ New session' })
    fireEvent.click(newBtn)
    fireEvent.click(newBtn)
    expect(client.createSessionMock).toHaveBeenCalledTimes(1)
    const firstCreateReqId = client.createSessionMock.mock.calls[0]?.[0]?.requestId
    expect(firstCreateReqId).toBeTruthy()

    // First attempt fails (e.g. PC dropped mid-create); retry sends the exact same requestId.
    pendingCreate.reject(new Error('Tunnel lost'))
    await screen.findByRole('alert')

    client.sessions = [{ id: 'sess-existing', title: 'Existing' }, { id: 'sess-new', title: 'New Session' }]
    fireEvent.click(screen.getByRole('button', { name: '+ New session' }))
    await waitFor(() => {
      expect(client.createSessionMock).toHaveBeenCalledTimes(2)
    })
    expect(client.createSessionMock.mock.calls[1]?.[0]?.requestId).toBe(firstCreateReqId)
  })
})
