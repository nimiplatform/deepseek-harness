import { ChildProcess } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import type { NimiLocalAppAIConsumptionClient } from '@nimiplatform/sdk/app'
import { createNimiError } from '@nimiplatform/sdk/types'
import { createNimiModelCatalog, serveNimiText } from '../src/nimi-text.ts'

const request = { messages: [{ role: 'user' as const, text: 'Hello.' }] }
const id = '00000000-0000-4000-8000-000000000001'

function setup(streamTurn: NimiLocalAppAIConsumptionClient['text']['streamTurn']) {
  const child = Object.assign(new ChildProcess(), {
    connected: true,
    send: vi.fn((_message: object, callback: (error: Error | null) => void) => { callback(null); return true }),
  })
  const upload = vi.fn(async () => ({ artifactId: 'owned-image', sizeBytes: 3, mimeType: 'image/png' as const }))
  const bridge = serveNimiText(child, { text: { streamTurn }, artifacts: { upload: vi.fn(), uploadStream: upload, read: vi.fn() } })
  return { child, bridge, upload }
}

describe('Nimi text IPC server', () => {
  it('forwards the selected reasoning input to the protected text client', async () => {
    const reasoning = { activation: 'required', effort: 'low', presentation: 'hidden' } as const
    const received = vi.fn()
    const { bridge } = setup(async (input) => {
      received(input.reasoning)
      return {
        async *[Symbol.asyncIterator]() { yield { type: 'completed', sequence: '1', traceId: 'test', finishReason: 'stop' } },
        async cancel() {},
      }
    })
    bridge.receive({ type: 'nimi-text', operation: 'open', id, input: { ...request, reasoning } })
    await vi.waitFor(() => expect(received).toHaveBeenCalledWith(reasoning))
    bridge.dispose()
  })

  it('pulls one event at a time and releases the stream on EOF', async () => {
    const next = vi.fn()
    const cancel = vi.fn()
    const { bridge, child } = setup(async () => ({
      async *[Symbol.asyncIterator]() {
        next()
        yield { type: 'completed', sequence: '1', traceId: 'test', finishReason: 'stop' as const }
      },
      cancel,
    }))
    expect(bridge.receive({ type: 'other' })).toBe(false)
    bridge.receive({ type: 'nimi-text', operation: 'open', id, input: request })
    await vi.waitFor(() => expect(child.send).toHaveBeenCalledWith({ type: 'nimi-text-reply', id, opened: true }, expect.any(Function)))
    expect(next).not.toHaveBeenCalled()
    bridge.receive({ type: 'nimi-text', operation: 'next', id })
    await vi.waitFor(() => expect(child.send).toHaveBeenCalledWith({
      type: 'nimi-text-reply', id, event: { type: 'completed', sequence: '1', traceId: 'test', finishReason: 'stop' },
    }, expect.any(Function)))
    bridge.receive({ type: 'nimi-text', operation: 'next', id })
    await vi.waitFor(() => expect(child.send).toHaveBeenCalledWith({ type: 'nimi-text-reply', id, done: true }, expect.any(Function)))
    bridge.receive({ type: 'nimi-text', operation: 'next', id })
    expect(child.send).toHaveBeenLastCalledWith({
      type: 'nimi-text-reply', id, error: { reasonCode: 'NIMI_TEXT_STREAM_INVALID', actionHint: 'restart_the_app_request' },
    }, expect.any(Function))
    child.emit('disconnect')
    expect(cancel).not.toHaveBeenCalled()
  })

  it('cancels a pending open after close or disconnect, with no late reply', async () => {
    for (const method of ['close', 'disconnect']) {
      let resolve!: (stream: Awaited<ReturnType<NimiLocalAppAIConsumptionClient['text']['streamTurn']>>) => void
      const cancel = vi.fn()
      const { bridge, child } = setup(() => new Promise((accept) => { resolve = accept }))
      bridge.receive({ type: 'nimi-text', operation: 'open', id, input: request })
      await Promise.resolve()
      if (method === 'close') bridge.receive({ type: 'nimi-text', operation: 'close', id })
      else { child.connected = false; child.emit('disconnect') }
      resolve({ async *[Symbol.asyncIterator]() {}, cancel })
      await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
      expect(child.send).not.toHaveBeenCalled()
    }
  })

  it('preserves structured error and uncertain-outcome facts across an open failure', async () => {
    const interruption = { cause: 'runtime-restart' as const, resubmitDisposition: 'outcome-uncertain' as const }
    const error = createNimiError({
      reasonCode: 'AI_EXECUTION_INTERRUPTED', actionHint: 'review_outcome', traceId: 'native-trace',
      interruption, message: 'Interrupted.', retryable: false,
    })
    const { bridge, child } = setup(async () => { throw error })
    bridge.receive({ type: 'nimi-text', operation: 'open', id, input: request })
    await vi.waitFor(() => expect(child.send).toHaveBeenCalledWith(expect.objectContaining({
      type: 'nimi-text-reply', id,
      error: expect.objectContaining({
        reasonCode: 'AI_EXECUTION_INTERRUPTED', actionHint: 'review_outcome', traceId: 'native-trace', interruption,
      }),
    }), expect.any(Function)))
  })

  it('rejects excessive opens before creating another protected request', async () => {
    const open = vi.fn(async () => ({ async *[Symbol.asyncIterator]() {}, cancel: vi.fn() }))
    const { bridge, child } = setup(open)
    for (let index = 0; index < 9; index++) {
      bridge.receive({ type: 'nimi-text', operation: 'open', id: id.slice(0, -1) + index, input: request })
    }
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(8))
    expect(child.send).toHaveBeenCalledWith({
      type: 'nimi-text-reply', id: id.slice(0, -1) + '8',
      error: { reasonCode: 'NIMI_TEXT_CAPACITY_EXCEEDED', actionHint: 'restart_the_app_request' },
    }, expect.any(Function))
    bridge.dispose()
  })

  it('publishes stable config.main model ID without embedded sha256 hashes and delegates exclusively to main', async () => {
    const get = vi.fn(async (query?: { slotId?: string }) => {
      expect(query).toEqual({ slotId: 'main' })
      return {
        record: { slotId: 'main', revision: 'rev-1' },
        revision: 'rev-1',
        config: { capabilities: [] },
        effectiveSelections: [{
          capabilityContract: 'text.generate',
          state: 'ready',
          resource: {
            oneofKind: 'cloud',
            cloud: {
              connector: { connectorRef: 'c1', label: 'Cloud' },
              target: { label: 'Model-A', target: { provider: 'openai', modelId: 'model-a', targetSource: 'catalog' } },
            },
          },
          reasons: [],
        }],
      }
    })
    const overwrite = vi.fn()
    const catalog = createNimiModelCatalog({ get, overwrite } as never)
    const models = await catalog.list()
    expect(models).toHaveLength(1)
    expect(models[0]?.id).toBe('config.main')
    expect(models[0]?.slotId).toBe('main')
    expect(models[0]?.revision).toBe('rev-1')
    const info = await catalog.get('main')
    expect(info.id).toBe('config.main')
    expect('revisionIdentity' in info ? info.revisionIdentity : '').toMatch(/^[0-9a-f]{64}$/u)
    expect('selection' in info ? info.selection : undefined).toEqual({ slotId: 'main', expectedRevision: 'rev-1' })
    expect(overwrite).not.toHaveBeenCalled()
    expect('ensureRouteConfig' in catalog).toBe(false)
  })

  it('reports speech configuration errors without reading the chat model', async () => {
    const get = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ effectiveSelections: [] })
    const catalog = createNimiModelCatalog({ get } as never)
    await expect(catalog.speechRoute('audio.synthesize')).rejects.toThrow('offline')
    await expect(catalog.speechRoute('audio.transcribe')).resolves.toBeNull()
    expect(get.mock.calls).toEqual([[{ slotId: 'speech' }], [{ slotId: 'transcribe' }]])
  })

  it('transcribes audio over Host<->Worker IPC via artifacts.uploadStream + scenarioJobs', async () => {
    const child = Object.assign(new ChildProcess(), {
      connected: true,
      send: vi.fn((_message: object, callback: (error: Error | null) => void) => { callback(null); return true }),
    })
    const upload = vi.fn(async () => ({ artifactId: 'audio-art-1', sizeBytes: 10, mimeType: 'audio/mpeg' as const }))
    const submit = vi.fn(async () => ({
      job: {
        jobId: 'job-1',
        status: 'completed' as const,
        transcription: { status: 'transcribed' as const, text: 'hello from nimi audio', language: 'en', words: [] },
      },
    }))
    const bridge = serveNimiText(child, {
      text: { streamTurn: vi.fn() },
      artifacts: { uploadStream: upload },
      scenarioJobs: { submit, get: vi.fn(), subscribe: vi.fn(), cancel: vi.fn() },
    } as never)

    bridge.receive({
      type: 'nimi-text',
      operation: 'transcribe-audio',
      id,
      data: Buffer.from('fake-audio').toString('base64'),
      mimeType: 'audio/mpeg',
      language: 'en',
    })
    await vi.waitFor(() => expect(child.send).toHaveBeenCalledWith(expect.objectContaining({
      type: 'nimi-text-reply',
      id,
      transcription: expect.objectContaining({ text: 'hello from nimi audio', language: 'en' }),
    }), expect.any(Function)))
    expect(upload).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'speech-transcribe',
      responseFormat: '',
      inputs: [{ role: 'source', ref: { artifactId: 'audio-art-1' }, mediaKind: 'audio' }],
    }), { selection: { slotId: 'transcribe' } })

    for (const override of [{ slotId: 'main' }, { slotId: 'transcribe' }, { configRef: 'main' }]) {
      vi.mocked(child.send).mockClear()
      bridge.receive({
        type: 'nimi-text', operation: 'transcribe-audio', id,
        data: Buffer.from('fake-audio').toString('base64'), mimeType: 'audio/mpeg', ...override,
      })
      expect(child.send).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.objectContaining({ reasonCode: 'NIMI_CONFIGURATION_REFERENCE_INVALID' }),
      }), expect.any(Function))
    }
    expect(upload).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledOnce()
    bridge.dispose()
  })

  it('reports unconfigured main slot gracefully without mutating aiConfig and rejects ad-hoc IPC writes', async () => {
    const overwrite = vi.fn()
    const missingCatalog = createNimiModelCatalog({
      get: vi.fn(async () => {
        throw Object.assign(new Error('not found'), { reasonCode: 'not-found' })
      }),
      overwrite,
    } as never)

    expect(await missingCatalog.list()).toEqual([])
    expect(await missingCatalog.get()).toMatchObject({
      id: 'config.main',
      slotId: 'main',
      ready: false,
      routeKind: 'unset',
    })
    expect(overwrite).not.toHaveBeenCalled()

    const child = Object.assign(new ChildProcess(), {
      connected: true,
      send: vi.fn((_message: object, callback: (error: Error | null) => void) => { callback(null); return true }),
    })
    const bridge = serveNimiText(
      child,
      { text: { streamTurn: vi.fn() }, artifacts: { upload: vi.fn(), uploadStream: vi.fn(), read: vi.fn() } },
      missingCatalog,
    )
    bridge.receive({ type: 'nimi-text', id, operation: 'ensure-route-config', route: 'local' })
    expect(child.send).toHaveBeenCalledWith({
      type: 'nimi-text-reply',
      id,
      error: { reasonCode: 'NIMI_TEXT_REQUEST_INVALID', actionHint: 'restart_the_app_request' },
    }, expect.any(Function))
    expect(overwrite).not.toHaveBeenCalled()
    bridge.dispose()
  })
})
