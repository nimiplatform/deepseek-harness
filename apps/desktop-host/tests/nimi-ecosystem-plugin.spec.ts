import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import {
  buildDiffPreview,
  buildHomeChatSeedEvents,
  installNimiEcosystemPlugin,
  resolveContainedWorkspacePath,
  type NimiEcosystemClient,
  type NimiWorkerIntegrationTarget,
} from '../src/nimi-ecosystem-plugin.ts'

interface TestTool {
  readonly name: string
  execute(input: unknown, context: { signal: AbortSignal; agent?: object }): Promise<unknown>
}

type TestListener = (...args: unknown[]) => Promise<unknown>

function createFakeContext(services: Record<string, unknown>) {
  const listeners = new Map<string, TestListener[]>()
  const registeredTools = new Map<string, TestTool>()
  const toolsService = {
    register: vi.fn((def: TestTool) => {
      registeredTools.set(def.name, def)
      return () => { registeredTools.delete(def.name) }
    }),
  }
  const allServices: Record<string, unknown> = { tools: toolsService, ...services }
  const ctx = {
    get: (key: string) => allServices[key],
    on: (event: string, listener: TestListener, opts?: { prepend?: boolean }) => {
      const list = listeners.get(event) ?? []
      if (opts?.prepend) list.unshift(listener)
      else list.push(listener)
      listeners.set(event, list)
      return () => {
        const idx = list.indexOf(listener)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
  }
  const tool = (name: string): TestTool => {
    const definition = registeredTools.get(name)
    if (definition === undefined) throw new Error(`Missing tool ${name}`)
    return definition
  }
  return { ctx: ctx as never, tool, listeners }
}

describe('Nimi worker ecosystem plugin', () => {
  it('creates once per remote request and rejects model overrides before touching the workspace', async () => {
    const pending = Promise.withResolvers<{ sessionId: SessionId }>()
    const create = vi.fn(() => pending.promise)
    const { ctx } = createFakeContext({
      sessionController: { create },
      workspaceRegistry: { list: () => [{ id: 'workspace' }] },
    })
    const plugin = installNimiEcosystemPlugin(ctx, { attachProcessRpc: false })
    try {
      const requestId = '00000000-0000-4000-8000-000000000001'
      const invoke = (extra: object = {}) => plugin.handleWorkerRpc('remote.session.create', { requestId, ...extra })
      await expect(invoke({ slotId: 'speech' })).rejects.toThrow('only requestId')
      await expect(invoke({ configRef: 'main' })).rejects.toThrow('only requestId')
      expect(create).not.toHaveBeenCalled()
      const first = invoke()
      const duplicate = invoke()
      pending.resolve({ sessionId: SessionId('created') })
      await expect(first).resolves.toMatchObject({ id: 'created' })
      await expect(duplicate).resolves.toEqual(await invoke())
      expect(create).toHaveBeenCalledOnce()
      create.mockRejectedValueOnce(new Error('creation failed'))
      await expect(plugin.handleWorkerRpc('remote.session.create', {
        requestId: '00000000-0000-4000-8000-000000000002',
      })).rejects.toThrow('creation failed')
    } finally {
      plugin.dispose()
    }
  })

  it('acknowledges the adopted chat revision only after the adapter confirms it', async () => {
    const { ctx } = createFakeContext({})
    const pending = Promise.withResolvers<undefined>()
    const adopt = vi.fn(() => pending.promise)
    const plugin = installNimiEcosystemPlugin(ctx, { attachProcessRpc: false, adoptModelRevision: adopt })
    try {
      const controller = new AbortController()
      const done = vi.fn()
      const call = plugin.handleWorkerRpc('nimi.adoptModelRevision', { slotId: 'main' }, controller.signal).then(done)
      await Promise.resolve()
      expect(adopt).toHaveBeenCalledWith('main', controller.signal)
      expect(done).not.toHaveBeenCalled()
      pending.resolve(undefined)
      await call
      expect(done).toHaveBeenCalledOnce()

      adopt.mockRejectedValueOnce(new Error('configuration unavailable'))
      await expect(plugin.handleWorkerRpc('nimi.adoptModelRevision', {})).rejects.toThrow('configuration unavailable')
      await expect(plugin.handleWorkerRpc('nimi.adoptModelRevision', { slotId: 1 })).rejects.toThrow('Invalid Nimi model slot')
      expect(adopt).toHaveBeenCalledTimes(2)
    } finally {
      plugin.dispose()
    }
  })

  it('uses the requested session workspace and rejects file access when it is unavailable', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'nimi-remote-workspace-'))
    try {
      await writeFile(join(workspace, 'example.txt'), 'workspace contents')
      const { ctx } = createFakeContext({
        sessions: { get: (id: SessionId) => id === 'open' ? { header: { cwd: workspace } } : undefined },
        sessionPersistence: { stat: async (id: SessionId) => id === 'cold' ? { header: { cwd: workspace } } : undefined },
        workspaceRegistry: { list: () => [{ id: 'default', path: workspace }] },
      })
      const plugin = installNimiEcosystemPlugin(ctx, { attachProcessRpc: false })
      try {
        for (const sessionId of ['open', 'cold']) {
          await expect(plugin.handleWorkerRpc('remote.session.listFiles', { sessionId })).resolves.toMatchObject({
            items: [{ name: 'example.txt', directory: false }],
          })
        }
        await expect(plugin.handleWorkerRpc('remote.session.listFiles', { sessionId: 'missing' }))
          .rejects.toMatchObject({ errorCode: 'SESSION_WORKSPACE_UNAVAILABLE' })
      } finally {
        plugin.dispose()
      }
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('enforces strict workspace realpath containment against traversal and symlink escapes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nimi-ws-'))
    const outside = await mkdtemp(join(tmpdir(), 'nimi-out-'))
    try {
      await mkdir(join(root, 'sub'), { recursive: true })
      await writeFile(join(root, 'sub', 'ok.txt'), 'safe')
      await writeFile(join(outside, 'secret.txt'), 'secret')
      await symlink(join(outside, 'secret.txt'), join(root, 'escape-link.txt'))

      const ok = await resolveContainedWorkspacePath(root, 'sub/ok.txt')
      expect(ok.relativePosix).toBe('sub/ok.txt')

      await expect(resolveContainedWorkspacePath(root, '../escape')).rejects.toThrow('outside')
      await expect(resolveContainedWorkspacePath(root, '/etc/passwd')).rejects.toThrow('relative')
      await expect(resolveContainedWorkspacePath(root, 'escape-link.txt')).rejects.toThrow('escapes')
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('builds structured diff previews for shell, edit, and write tools', () => {
    expect(buildDiffPreview('bash', { command: 'pnpm test' })).toEqual({
      kind: 'command',
      command: 'pnpm test',
    })
    expect(buildDiffPreview('str_replace_editor', { path: 'src/a.ts', old_str: 'foo', new_str: 'bar' })).toEqual({
      kind: 'edit',
      path: 'src/a.ts',
      replacements: [{ oldText: 'foo', newText: 'bar' }],
    })
    expect(buildDiffPreview('write_file', { path: 'notes.md', content: '# Hi' })).toEqual({
      kind: 'write',
      path: 'notes.md',
      content: '# Hi',
    })
  })

  it('builds valid DSH seed logs with surface-node-0 system head for nimi.home-chat.v1', () => {
    const seed = buildHomeChatSeedEvents({
      format: 'nimi.home-chat.v1',
      title: 'Handoff',
      messages: [
        { role: 'user', text: 'First question', timestamp: 1700000001000 },
        { role: 'assistant', text: 'First answer', timestamp: 1700000002000 },
      ],
      digest: 'a'.repeat(64),
    })
    expect(seed.events.map(e => e.type)).toEqual([
      'turn/start',
      'step/start',
      'system/message',
      'user/message',
      'assistant/message',
      'step/end',
      'turn/end',
      'session/title',
    ])
    expect(seed.events[0]?.seq).toBe(0)
    expect(seed.events[7]).toMatchObject({
      seq: 7,
      data: { title: 'Handoff', messageSeqs: [], source: { kind: 'user' } },
    })
  })

  it('registers integration consume & audio tools with approval gating and uncertain-effect honesty', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'nimi-tools-'))
    try {
      await writeFile(join(workspace, 'voice.mp3'), Buffer.from('audio-bytes'))
      const client: NimiEcosystemClient = {
        listIntegrations: vi.fn<NimiEcosystemClient['listIntegrations']>(async () => [
          {
            targetRef: 't-self',
            integrationId: 'ai.nimi.dsh.sessions',
            displayName: 'Self',
            skill: 'self',
            available: true,
            operations: [],
          },
          {
            targetRef: 't-feishu',
            integrationId: 'im.feishu',
            displayName: 'Feishu',
            skill: 'Send and read Feishu messages',
            available: true,
            operations: [
              {
                name: 'chat.read', granted: true, displayName: 'Read chat', description: 'Read messages',
                effect: 'read', retryPolicy: 'safe', supportsCancel: false, inputSchemaJson: '{}', outputSchemaJson: '{}',
              },
              {
                name: 'chat.send', granted: true, displayName: 'Send chat', description: 'Send message',
                effect: 'write', retryPolicy: 'none', supportsCancel: false, inputSchemaJson: '{}', outputSchemaJson: '{}',
              },
            ],
          },
        ]),
        invokeIntegration: vi.fn(async () => ({
          callId: 'call-uncertain-9',
          status: 'unconfirmed' as const,
          uncertainEffect: true,
        })),
        getIntegrationCall: vi.fn(async callId => ({
          callId,
          status: 'completed' as const,
          resultJson: '{"ok":true}',
        })),
        cancelIntegrationCall: vi.fn(async () => ({ canceled: true })),
        putActivity: vi.fn(async () => undefined),
        transcribeAudio: vi.fn(async () => ({ text: 'transcribed hello' })),
      }

      const { ctx, tool, listeners } = createFakeContext({
        workspaceRegistry: { list: () => [{ id: 'w1', path: workspace }] },
      })
      const plugin = installNimiEcosystemPlugin(ctx, { client, homeDir: workspace, attachProcessRpc: false })

      const signal = new AbortController().signal
      const found = await tool('find_nimi_integrations').execute({}, { signal })
      expect(found).toMatchObject({ targets: [{ displayName: 'Feishu', operations: [{ effect: 'read' }, { effect: 'write' }] }] })

      // tools/pre-execute MUST return kind:'ask' for invoke_nimi_integration
      const preExec = listeners.get('tools/pre-execute')![0]!
      const decision = await preExec({
        callId: 'call-1',
        name: 'invoke_nimi_integration',
        arguments: { targetRef: 't-feishu', operation: 'chat.send', argumentsJson: '{"text":"hi"}' },
      }, vi.fn(async () => ({ kind: 'allow' })))
      expect(decision).toMatchObject({ kind: 'ask', reason: expect.stringMatching(/(?=.*Feishu)(?=.*write)/u) })

      // Uncertain-effect invocation returns callId honesty without retry
      const invokeRes = await tool('invoke_nimi_integration').execute({
        targetRef: 't-feishu',
        operation: 'chat.send',
        argumentsJson: '{"text":"hi"}',
      }, { signal })
      expect(invokeRes).toMatchObject({
        status: 'unconfirmed',
        callId: 'call-uncertain-9',
        uncertainEffect: true,
      })
      expect(client.invokeIntegration).toHaveBeenCalledTimes(1)
      expect(client.getIntegrationCall).toHaveBeenCalledTimes(0)

      const receipt = await tool('check_nimi_integration_receipt').execute({ callId: 'call-uncertain-9' }, { signal })
      expect(receipt).toMatchObject({ callId: 'call-uncertain-9', status: 'completed', resultJson: '{"ok":true}' })

      const transcribed = await tool('nimi_transcribe_audio').execute({ path: 'voice.mp3', language: 'en' }, { signal })
      expect(transcribed).toMatchObject({ text: 'transcribed hello', path: 'voice.mp3', mimeType: 'audio/mpeg' })

      plugin.dispose()
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('bridges remote approval review/resolve with feedback when Desktop UI is unavailable and keeps observeProgress cold-safe', async () => {
    const client: NimiEcosystemClient = {
      listIntegrations: vi.fn(async () => []),
      invokeIntegration: vi.fn(),
      getIntegrationCall: vi.fn(),
      cancelIntegrationCall: vi.fn(),
      putActivity: vi.fn(async () => undefined),
      transcribeAudio: vi.fn(),
    }
    const readSession = vi.fn(async () => ({
      session: { version: 4, id: SessionId('cold-1'), createdAt: 1000, isSeeded: false },
      events: [
        { type: 'turn/start', seq: 0, time: 1000, data: { turn: 1 } },
        { type: 'assistant/message', seq: 1, time: 1001, data: { turn: 1, step: 1, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Cold answer' }], source: { kind: 'model', provider: 'nimi', model: 'configured' } }, stream: [] } },
        { type: 'turn/end', seq: 2, time: 1002, data: { turn: 1, reason: { kind: 'completed' } } },
      ],
    }))
    const resolveAgent = vi.fn()
    const { ctx, listeners } = createFakeContext({
      sessions: { get: () => undefined, list: () => [] },
      agents: { get: () => undefined },
      sessionQuery: { readSession },
      sessionController: { resolveAgent },
    })

    const plugin = installNimiEcosystemPlugin(ctx, { client, attachProcessRpc: false })

    // Cold observeProgress must NEVER open/resume an agent!
    const progress = await plugin.handleWorkerRpc('remote.session.observeProgress', { sessionId: 'cold-1' })
    expect(progress).toEqual({
      stage: 'done',
      turn: 1,
      text: 'Cold answer',
      truncated: false,
      hasPendingDecision: false,
    })
    expect(resolveAgent).not.toHaveBeenCalled()

    // Dual-channel approval when local UI returns 'unavailable'
    const inject = vi.fn()
    const preExec = listeners.get('tools/pre-execute')![0]!
    await preExec({ callId: 'tc-9', name: 'bash', arguments: { command: 'ls -la' } }, async () => ({ kind: 'allow' }))

    const approvalHandler = listeners.get('approval/request')![0]!
    const transfer = { agent: { id: SessionId('live-1'), inject }, toolName: 'invoke_nimi_integration', callId: 'file-1' }
    await preExec({ callId: 'file-1', name: transfer.toolName, arguments: { attachmentIndex: 1 } }, async () => ({ kind: 'allow' }))
    await expect(approvalHandler(transfer, async () => {
      await expect(plugin.handleWorkerRpc('remote.session.reviewDecision', { sessionId: 'live-1' }))
        .resolves.toMatchObject({ state: 'none' })
      return 'rejected'
    })).resolves.toBe('rejected')
    const approvalPromise = approvalHandler({
      agent: { id: SessionId('live-1'), inject },
      toolName: 'bash',
      callId: 'tc-9',
      reason: 'Run shell command',
    }, async () => 'unavailable')

    // Remote Companion inspects pending decision with structured diffPreview
    const review = await plugin.handleWorkerRpc('remote.session.reviewDecision', { sessionId: 'live-1' }) as { taskId: string; revision: number }
    expect(review).toMatchObject({
      state: 'review',
      taskId: 'tc-9',
      tool: 'bash',
      diffPreview: { kind: 'command', command: 'ls -la' },
    })

    // Remote Companion approves with feedback
    const resolved = await plugin.handleWorkerRpc('remote.session.resolveDecision', {
      sessionId: 'live-1',
      taskId: review.taskId,
      revision: review.revision,
      allow: true,
      feedback: 'Proceed carefully',
    })
    expect(resolved).toEqual({ outcome: 'recorded' })
    await expect(approvalPromise).resolves.toBe('allowed-once')
    expect(inject).toHaveBeenCalledOnce()

    plugin.dispose()
  })

  it('rejects tool routing arguments and appends events in nimi.importHomeChat', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-nimi-eco-home-'))
    const homeDir = await mkdtemp(join(tmpdir(), 'dsh-nimi-eco-homedir-'))
    await writeFile(join(workspace, 'clip.wav'), Buffer.from('RIFF0000WAVE'))
    try {
      const appendedBatches: unknown[] = []
      const coldSnapshots: unknown[] = []
      const persistedIds = new Set<string>()
      const transcribeAudio = vi.fn<NimiEcosystemClient['transcribeAudio']>(async () => ({ text: 'hello world' }))
      const client: NimiEcosystemClient = {
        listIntegrations: vi.fn(async () => []),
        invokeIntegration: vi.fn(),
        getIntegrationCall: vi.fn(),
        cancelIntegrationCall: vi.fn(),
        putActivity: vi.fn(async () => undefined),
        transcribeAudio,
      }
      const { ctx, tool } = createFakeContext({
        workspaceRegistry: { list: () => [{ path: workspace, attachSession: vi.fn(async () => undefined) }] },
        sessionPersistence: {
          create: async (header: { id: string }) => {
            persistedIds.add(String(header.id))
            return {
              append: async (events: readonly unknown[]) => {
                expect(Array.isArray(events)).toBe(true)
                appendedBatches.push(events)
              },
              flush: async () => undefined,
              close: async () => undefined,
            }
          },
          stat: async (id: string) => (persistedIds.has(String(id)) ? { id } : undefined),
        },
        sessionProjectionCache: { coldSnapshot: (...args: unknown[]) => { coldSnapshots.push(args) } },
      })

      const plugin = installNimiEcosystemPlugin(ctx, { client, attachProcessRpc: false, homeDir })

      // 1. nimi_transcribe_audio uses the declared `transcribe` slot even when active chat model is `config.main`
      const out = await tool('nimi_transcribe_audio').execute(
        { path: 'clip.wav' },
        { signal: new AbortController().signal, agent: { id: SessionId('s-audio'), model: { current: () => ({ provider: 'nimi', model: 'config.main' }) } } },
      )
      expect(out).toMatchObject({ text: 'hello world', path: 'clip.wav' })
      expect(transcribeAudio.mock.calls[0]?.[0]).toEqual({
        audioBytesBase64: Buffer.from('RIFF0000WAVE').toString('base64'),
        mimeType: 'audio/wav',
      })
      for (const override of [{ slotId: 'custom_asr' }, { configRef: 'main' }]) {
        await expect(tool('nimi_transcribe_audio').execute(
          { path: 'clip.wav', ...override },
          { signal: new AbortController().signal },
        )).rejects.toThrow('Transcription accepts only')
      }
      expect(transcribeAudio).toHaveBeenCalledOnce()

      // 2. nimi.importHomeChat appends events array, refreshes projection cache, and deduplicates cleanly
      const payload = {
        format: 'nimi.home-chat.v1',
        digest: 'a'.repeat(64),
        title: 'Home Chat Sync',
        messages: [
          { role: 'user', text: 'First question' },
          { role: 'assistant', text: 'First answer' },
        ],
        draft: 'Follow up',
      }
      const first = await plugin.handleWorkerRpc('nimi.importHomeChat', payload) as { sessionId: string }
      expect(first).toMatchObject({ title: 'Home Chat Sync', importedMessages: 2, deduplicated: false })
      expect(appendedBatches).toHaveLength(1)
      expect(coldSnapshots).toHaveLength(1)

      const second = await plugin.handleWorkerRpc('nimi.importHomeChat', payload)
      expect(second).toMatchObject({ sessionId: first.sessionId, importedMessages: 2, deduplicated: true })
      expect(appendedBatches).toHaveLength(1)

      plugin.dispose()
    } finally {
      await rm(workspace, { recursive: true, force: true })
      await rm(homeDir, { recursive: true, force: true })
    }
  })

  it('handles MCP targets with undefined skill in find_nimi_integrations and observes accepted calls to completion without resubmitting', async () => {
    const invokeIntegration = vi.fn(async () => ({
      callId: 'call-mcp-1',
      status: 'accepted' as const,
    }))
    const getIntegrationCall = vi.fn(async () => ({
      callId: 'call-mcp-1',
      status: 'completed' as const,
      resultJson: JSON.stringify({ notes: [{ id: 'note-1', text: 'ok' }] }),
    }))
    const client: NimiEcosystemClient = {
      listIntegrations: vi.fn<NimiEcosystemClient['listIntegrations']>(async () => [
        {
          targetRef: 'icon_mcp_1',
          integrationId: 'mcp',
          displayName: 'Local Acceptance MCP',
          available: true,
          operations: [
            {
              name: 'notes_read',
              granted: true,
              displayName: 'Read workspace notes',
              description: 'Read notes',
              effect: 'read' as const,
              retryPolicy: 'none',
              supportsCancel: false,
              inputSchemaJson: '{"type":"object"}',
              outputSchemaJson: '{"type":"object"}',
            },
          ],
        },
      ]),
      invokeIntegration,
      getIntegrationCall,
      cancelIntegrationCall: vi.fn(),
      putActivity: vi.fn(async () => undefined),
      transcribeAudio: vi.fn(),
    }
    const { ctx, tool } = createFakeContext({})

    const plugin = installNimiEcosystemPlugin(ctx, { client, attachProcessRpc: false })
    const found = await tool('find_nimi_integrations').execute(
      { query: 'Local Acceptance', effect: 'all' },
      { signal: new AbortController().signal },
    )
    expect(found).toMatchObject({ targets: [{ displayName: 'Local Acceptance MCP', skill: '' }] })

    const invoked = await tool('invoke_nimi_integration').execute(
      { targetRef: 'icon_mcp_1', operation: 'notes_read', arguments: {} },
      { signal: new AbortController().signal },
    )
    expect(invokeIntegration).toHaveBeenCalledTimes(1)
    expect(getIntegrationCall).toHaveBeenCalledWith('call-mcp-1', expect.any(AbortSignal))
    expect(invoked).toMatchObject({
      status: 'completed',
      callId: 'call-mcp-1',
      resultJson: JSON.stringify({ notes: [{ id: 'note-1', text: 'ok' }] }),
    })
    plugin.dispose()
  })
})

describe('Nimi review file sessions', () => {
  const stage = 'archive.preview.v1.stage'
  const review = 'archive.preview.v1.review'
  const file = Buffer.from('example')
  const sample = {
    name: 'copy.zip',
    bytes: file.length,
    attachmentId: 'sha256:' + createHash('sha256').update(file).digest('hex'),
  }
  function provider(ref: string, granted = true): NimiWorkerIntegrationTarget {
    const text = { type: 'string' }
    const operation = (name: string, input: object, output: object) => ({
      name,
      description: 'Check',
      granted,
      effect: 'write' as const,
      supportsCancel: false,
      assetTransfer: name === stage ? 'to-provider' : 'to-consumer',
      inputSchemaJson: JSON.stringify({ properties: input }),
      outputSchemaJson: JSON.stringify({ properties: output }),
      retryPolicy: 'none' as const,
    })
    return {
      integrationId: 'archive.preview.v1',
      displayName: 'Desk ' + ref,
      available: true,
      targetRef: ref,
      operations: [
        operation(stage, { inputType: { const: 'archive' } }, { inputRef: text, expiresAt: text }),
        operation(
          review,
          { inputs: { uniqueItems: true, maxItems: 2 } },
          { summary: text, findings: { type: 'array' } },
        ),
      ],
    }
  }

  async function fixture(workspace: string) {
    const signal = new AbortController().signal
    const targets = [provider('x'), provider('y')]
    const png = Buffer.from('local report')
    let sequence = 0
    const invoke = vi.fn<NimiEcosystemClient['invokeIntegration']>(async (req) => {
      const callId = `call-${++sequence}`
      const meta = { targetRef: req.targetRef, operation: req.operation, callId }
      if (req.operation === stage)
        return {
          ...meta,
          status: 'completed',
          resultJson: JSON.stringify({
            inputRef: `ref-${sequence}`,
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          }),
        }
      return { ...meta, status: 'unconfirmed', uncertainEffect: true }
    })
    const getIntegrationCall = vi.fn<NimiEcosystemClient['getIntegrationCall']>(async callId => ({
      callId,
      operation: review,
      targetRef: 'x',
      status: 'completed' as const,
      resultJson: JSON.stringify({
        method: 'poses',
        summary: 'two checks',
        findings: [{ inputRef: 'ref-1' }, { inputRef: 'ref-1' }],
      }),
      image: png.toString('base64'),
    }))
    const releaseReport = vi.fn(async () => {})
    const client: NimiEcosystemClient = {
      listIntegrations: async () => targets,
      invokeIntegration: invoke,
      getIntegrationCall,
      releaseReport,
      cancelIntegrationCall: vi.fn(),
      putActivity: vi.fn(),
      transcribeAudio: vi.fn(),
    }
    const { ctx, tool, listeners } = createFakeContext({
      sessions: { get: () => ({ header: { cwd: workspace } }) },
      attachments: {
        async *readFileStream() {
          yield file
        },
      },
    })
    const plugin = installNimiEcosystemPlugin(ctx, { client, homeDir: tmpdir(), attachProcessRpc: false })
    const agent = { id: SessionId('one') }
    const select = (...names: string[]) =>
      listeners.get('session/event')![0]!(agent, {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: names.map(name => ({ type: 'file', attachment: { ...sample, name } })),
        },
      })
    const find = (args: { query?: string } = {}) => tool('find_nimi_integrations').execute(args, { signal, agent })
    const stageArgs = { targetRef: 'x', operation: stage, attachmentIndex: 1, arguments: { inputType: 'archive' } }
    const reviewArgs = { targetRef: 'x', operation: review, arguments: { inputs: ['ref-1'] } }
    const prepare = async (args: object, owner = agent) => {
      const exec = {
        callId: `decision-${sequence}`,
        agent: owner,
        name: 'invoke_nimi_integration',
        arguments: args,
        signal,
      }
      const approval = await listeners.get('tools/pre-execute')![0]!(exec, async () => ({ kind: 'allow' }))
      return { approval, run: () => tool(exec.name).execute(args, exec) }
    }
    await select(sample.name)
    return {
      signal,
      plugin,
      targets,
      getIntegrationCall,
      releaseReport,
      agent,
      find,
      prepare,
      invoke,
      select,
      stageArgs,
      reviewArgs,
      png,
      tool,
    }
  }

  it('replays a file turn through registered hooks, showing only approved labels and saving a late report once', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-public-review-'))
    const f = await fixture(workspace)
    try {
      expect(await f.find()).toMatchObject({ attachments: [{ attachmentIndex: 1, name: 'copy.zip', bytes: 7 }] })
      const send = await f.prepare(f.stageArgs)
      expect(send.approval).toMatchObject({ kind: 'ask' })
      expect(send.approval).toHaveProperty('displayReason.en', expect.stringContaining('copy.zip'))
      const staged = await send.run()
      expect(JSON.stringify(staged)).not.toContain(file.toString('base64'))
      expect(f.invoke.mock.calls[0]?.[0].transfer).toMatchObject({
        mediaType: 'application/zip',
        data: file.toString('base64'),
      })
      await expect(send.run()).rejects.toThrow('approve')
      const receive = await f.prepare(f.reviewArgs)
      expect(receive.approval).toMatchObject({ kind: 'ask' })
      expect(receive.approval).toHaveProperty('displayReason.zh', expect.stringContaining('A · #1'))
      const pending = await receive.run()
      expect(pending).toMatchObject({ status: 'unconfirmed', callId: 'call-2' })
      const check = f.tool('check_nimi_integration_receipt')
      await expect(
        check.execute({ callId: 'call-2' }, { signal: f.signal, agent: { id: SessionId('two') } }),
      ).rejects.toThrow('session')
      expect(f.getIntegrationCall).not.toHaveBeenCalled()
      const observed = await check.execute({ callId: 'call-2' }, { signal: f.signal, agent: f.agent })
      const repeated = await check.execute({ callId: 'call-2' }, { signal: f.signal, agent: f.agent })
      expect(repeated).toEqual(observed)
      const files = await readdir(workspace)
      expect(files).toHaveLength(1)
      expect(observed).toMatchObject({ status: 'completed', savedFile: files[0] })
      expect(JSON.stringify(observed)).not.toContain(f.png.toString('base64'))
      expect(await readFile(join(workspace, files[0]!))).toEqual(f.png)
      expect(f.releaseReport).toHaveBeenCalledOnce()
      expect(f.invoke).toHaveBeenCalledTimes(2)
    } finally {
      f.plugin.dispose()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('rediscovers a new grant without reattaching files and preserves the chosen A/B order', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-review-order-'))
    const f = await fixture(workspace)
    try {
      // Desktop session trace: discover, wait for Home, query the family, stage twice, review.
      // Change the family and reverse the baseline to catch dependence on the original provider or upload order.
      await f.select('new.zip', 'old.zip')
      f.targets[0] = provider('x', false)
      expect(await f.find()).toMatchObject({ targets: [{ operations: [{ granted: false }, { granted: false }] }, {}] })
      expect(f.invoke).not.toHaveBeenCalled()
      f.targets[0] = provider('x')
      expect(await f.find({ query: 'archive.preview.v1' })).toMatchObject({
        targets: [{ operations: [{ granted: true }, { granted: true }] }, {}],
        attachments: [{ name: 'new.zip' }, { name: 'old.zip' }],
      })
      await (await f.prepare(f.stageArgs)).run()
      await (await f.prepare({ ...f.stageArgs, attachmentIndex: 2 })).run()
      const args = { ...f.reviewArgs, arguments: { inputs: ['ref-2', 'ref-1'] } }
      const compare = await f.prepare(args)
      expect(compare.approval).toMatchInlineSnapshot(`
        {
          "displayReason": {
            "en": "Desk x · archive.preview.v1.review
        Review and save the PNG in the session workspace
        A · #2 "old.zip" (7 B, sha256:50d858e0)
        B · #1 "new.zip" (7 B, sha256:50d858e0)",
            "zh": "Desk x · archive.preview.v1.review
        按以下顺序检查，保存 PNG 到当前工作区
        A · #2 "old.zip" (7 B, sha256:50d858e0)
        B · #1 "new.zip" (7 B, sha256:50d858e0)",
          },
          "kind": "ask",
          "reason": "Desk x · archive.preview.v1.review
        Review and save the PNG in the session workspace
        A · #2 "old.zip" (7 B, sha256:50d858e0)
        B · #1 "new.zip" (7 B, sha256:50d858e0)",
        }
      `)
      const sent = await compare.run()
      expect(sent).toMatchObject({ status: 'unconfirmed', callId: 'call-3' })
      expect(f.invoke.mock.calls[2]?.[0]).toEqual({
        targetRef: 'x',
        operation: review,
        inputJson: '{"inputs":["ref-2","ref-1"]}',
        transfer: { direction: 'to-consumer' },
      })
    } finally {
      f.plugin.dispose()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('blocks changed attachments, revoked access, another target or session, and foreign findings', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-revocation-'))
    const f = await fixture(workspace)
    try {
      f.targets[0] = provider('x', false)
      expect(await f.find()).toMatchObject({
        targets: [{ operations: [{ granted: false }, { granted: false }] }, {}],
      })
      expect((await f.prepare(f.stageArgs)).approval).toMatchObject({ kind: 'deny' })
      f.targets[0] = provider('x')
      await f.find()
      const stale = await f.prepare(f.stageArgs)
      f.targets[0] = provider('x', false)
      await expect(stale.run()).rejects.toThrow('authorize')
      f.targets[0] = provider('x')
      const previous = await f.prepare(f.stageArgs)
      await f.select('different.zip')
      await expect(previous.run()).rejects.toThrow('changed')
      expect(f.invoke).not.toHaveBeenCalled()
      await (await f.prepare(f.stageArgs)).run()
      expect((await f.prepare({ ...f.reviewArgs, targetRef: 'y' })).approval).toMatchObject({ kind: 'deny' })
      expect((await f.prepare(f.reviewArgs, { id: SessionId('other') })).approval).toMatchObject({ kind: 'deny' })
      const request = await f.prepare(f.reviewArgs)
      await request.run()
      f.getIntegrationCall.mockResolvedValueOnce({
        callId: 'call-2',
        operation: review,
        targetRef: 'x',
        status: 'completed',
        image: f.png.toString('base64'),
        resultJson: JSON.stringify({
          method: 'poses',
          summary: 'bad',
          findings: [{ inputRef: 'ref-1' }, { inputRef: 'foreign' }],
        }),
      })
      await expect(
        f
          .tool('check_nimi_integration_receipt')
          .execute({ callId: 'call-2' }, { signal: f.signal, agent: f.agent }),
      ).rejects.toThrow('match')
      expect(await readdir(workspace)).toEqual([])
    } finally {
      f.plugin.dispose()
      await rm(workspace, { recursive: true, force: true })
    }
  })
})
