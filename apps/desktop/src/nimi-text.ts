/** Serve text turns, image uploads, audio transcription, and declared-slot model reads over one Desktop Host's private IPC. */
import { createHash } from 'node:crypto'
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main'
import type { NimiCloudModelTarget } from '@nimiplatform/sdk/ai'
import type { ChildProcess } from 'node:child_process'
import type { NimiLocalAppAIConsumptionClient, NimiLocalAppTextTurnInput } from '@nimiplatform/sdk/app'
import { extractNimiErrorFields } from '@nimiplatform/sdk/types'

type ConfigService = NimiElectronAppBusinessServices['aiConfig']
type Snapshot = Awaited<ReturnType<ConfigService['get']>>

export type NimiRouteKind = 'cloud' | 'local' | 'unset'

const MAIN_TEXT_SLOT_ID = 'main'
const SLOT_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u

export interface NimiSavedConfigChoice {
  readonly id: string
  readonly slotId: string
  readonly configRef: string
  readonly name: string
  readonly isDefault: boolean
  readonly revision: string
  readonly routeKind: NimiRouteKind
  readonly connectorRef?: string
  readonly connectorLabel?: string
  readonly provider?: string
  readonly targetLabel?: string
  readonly targetKey?: string
  readonly localLoadoutRevision?: string
}

const MAX_IMAGE_BYTES = 32 * 1024 * 1024
const MAX_AUDIO_BYTES = 25 * 1024 * 1024
const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/wav',
  'audio/x-wav',
  'audio/mpeg',
  'audio/mp3',
  'audio/flac',
  'audio/ogg',
  'audio/webm',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
])

function normalizeCloudTarget(raw: unknown): NimiCloudModelTarget | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const provider = typeof record.provider === 'string' ? record.provider.trim() : ''
  const modelId = typeof record.modelId === 'string' ? record.modelId.trim() : ''
  if (!provider || !modelId) return undefined
  const targetSource = record.targetSource === 'catalog' || record.targetSource === 'discovered' || record.targetSource === 'direct'
    ? record.targetSource
    : 'catalog'
  return {
    provider,
    modelId,
    wireDialect: typeof record.wireDialect === 'string' ? record.wireDialect : '',
    targetSource,
    ...(typeof record.providerBindingId === 'string' && record.providerBindingId
      ? { providerBindingId: record.providerBindingId }
      : {}),
  }
}

export function canonicalTargetKey(raw: unknown): string {
  const target = normalizeCloudTarget(raw)
  if (!target) return ''
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(target).sort()) {
    sorted[key] = (target as unknown as Record<string, unknown>)[key]
  }
  try { return JSON.stringify(sorted) } catch { return '' }
}

function slotDisplayLabel(slotId: string, targetLabel?: string, routeKind?: NimiRouteKind): string {
  if (slotId === MAIN_TEXT_SLOT_ID) return targetLabel || 'Default'
  if (targetLabel) return routeKind === 'local' ? `Local · ${targetLabel}` : targetLabel
  return slotId
}

function unconfiguredMainModelInfo() {
  return {
    id: `config.${MAIN_TEXT_SLOT_ID}`,
    slotId: MAIN_TEXT_SLOT_ID,
    configRef: MAIN_TEXT_SLOT_ID,
    name: 'Coding & Chat Model',
    routeKind: 'unset' as const,
    ready: false,
    imageInput: false,
    streamCarriers: [] as readonly { kind: string; version: number }[],
  }
}

function isNotFoundError(error: unknown): boolean {
  const fields = extractNimiErrorFields(error)
  const raw = (error as { reasonCode?: unknown } | null)?.reasonCode
  const code = (fields.reasonCode || (typeof raw === 'string' ? raw : '')).toLowerCase()
  return code === 'not-found' || code === 'ai_config_not_found' || code === 'not_found'
}

function modelInfo(snapshot: Snapshot) {
  const record = snapshot.record
  if (!record) return unconfiguredMainModelInfo()
  const slotId = record.slotId || MAIN_TEXT_SLOT_ID
  const selection = snapshot.effectiveSelections.find(item => item.capabilityContract === 'text.generate')
  const intent = snapshot.config?.capabilities?.find(item => item.capabilityContract === 'text.generate')
  const resource = selection?.resource
  const local = resource?.oneofKind === 'local' ? resource.local : undefined
  const cloud = resource?.oneofKind === 'cloud' ? resource.cloud : undefined
  const routeKind: NimiRouteKind = local || intent?.route.oneofKind === 'local'
    ? 'local'
    : cloud || intent?.route.oneofKind === 'cloud'
      ? 'cloud'
      : 'unset'
  const intentCloudTarget = intent?.route.oneofKind === 'cloud' ? normalizeCloudTarget(intent.route.cloud.target) : undefined
  const effectiveCloudTarget = cloud?.target.target ? normalizeCloudTarget(cloud.target.target) : undefined
  const normalizedTarget = intentCloudTarget ?? effectiveCloudTarget
  const targetKey = routeKind === 'cloud' ? canonicalTargetKey(normalizedTarget) : undefined
  const connectorRef = cloud?.connector.connectorRef ?? (intent?.route.oneofKind === 'cloud' ? intent.route.cloud.connectorRef : undefined)
  const connectorLabel = cloud?.connector.label
  const provider = cloud?.connector.provider ?? normalizedTarget?.provider
  const selectionSpec: NonNullable<NimiLocalAppTextTurnInput['selection']> = {
    slotId,
    expectedRevision: record.revision,
    ...(local && selection?.localLoadoutRevision ? {
      expectedLocalLoadoutRef: local.loadoutRef,
      expectedLocalLoadoutRevision: selection.localLoadoutRevision,
    } : {}),
  }
  const target = local?.implementation.implementationId ?? cloud?.target.target
  const revisionIdentity = createHash('sha256').update(JSON.stringify([selectionSpec, target])).digest('hex')
  const textProfile = selection?.capabilityProfile?.detail?.oneofKind === 'text'
    ? selection.capabilityProfile.detail.text
    : undefined
  const targetLabel = cloud?.target.label ?? local?.label
  const contextWindow = selection?.capabilityProfile?.contextWindowTokens
  return {
    /** Stable slotId-keyed model ID (never embeds revision/sha256). */
    id: `config.${slotId}`,
    slotId,
    configRef: slotId,
    revisionIdentity,
    name: slotDisplayLabel(slotId, targetLabel, routeKind),
    routeKind,
    ...(connectorRef ? { connectorRef } : {}),
    ...(connectorLabel ? { connectorLabel } : {}),
    ...(provider ? { provider } : {}),
    ...(targetKey ? { targetKey } : {}),
    targetLabel,
    ready: Boolean(resource && selection?.state === 'ready'),
    selection: selectionSpec,
    ...(textProfile?.reasoning ? { reasoningInput: textProfile.reasoning } : {}),
    imageInput: (local?.configuredFeatures ?? cloud?.target.supportedFeatures ?? []).includes('input.image'),
    streamCarriers: (textProfile?.replay?.acceptedCarriers ?? [])
      .filter(carrier => carrier.executionModes.includes('stream'))
      .map(({ kind, version }) => ({ kind, version })),
    ...(contextWindow === undefined ? {} : { contextWindow }),
  }
}

export function createNimiModelCatalog(service: ConfigService) {
  async function readMainSlotSnapshot(): Promise<Snapshot | null> {
    try {
      return await service.get({ slotId: MAIN_TEXT_SLOT_ID })
    } catch (error) {
      if (isNotFoundError(error)) return null
      throw error
    }
  }

  return {
    async list(): Promise<readonly NimiSavedConfigChoice[]> {
      const snapshot = await readMainSlotSnapshot()
      if (!snapshot?.record) return []
      const model = modelInfo(snapshot)
      if (!model.ready) return []
      const revision = snapshot.record.revision
      const selection = 'selection' in model ? model.selection : undefined
      return [{
        id: model.id,
        slotId: MAIN_TEXT_SLOT_ID,
        configRef: MAIN_TEXT_SLOT_ID,
        name: model.name,
        isDefault: true,
        revision,
        routeKind: model.routeKind,
        ...('connectorRef' in model && model.connectorRef ? { connectorRef: model.connectorRef } : {}),
        ...('connectorLabel' in model && model.connectorLabel ? { connectorLabel: model.connectorLabel } : {}),
        ...('provider' in model && model.provider ? { provider: model.provider } : {}),
        ...('targetKey' in model && model.targetKey ? { targetKey: model.targetKey } : {}),
        ...(selection?.expectedLocalLoadoutRevision
          ? { localLoadoutRevision: selection.expectedLocalLoadoutRevision }
          : {}),
        ...('targetLabel' in model && model.targetLabel ? { targetLabel: model.targetLabel } : {}),
      }]
    },
    async speechRoute(capability: 'audio.synthesize' | 'audio.transcribe') {
      const preferredSlot = capability === 'audio.transcribe' ? 'transcribe' : 'speech'
      const snapshot = await service.get({ slotId: preferredSlot }).catch(() => service.get({ slotId: MAIN_TEXT_SLOT_ID }))
      const target = snapshot.effectiveSelections.find(s => s.capabilityContract === capability && s.state === 'ready')
      return target?.resource?.oneofKind ?? null
    },
    async get(_slotId?: string) {
      const snapshot = await readMainSlotSnapshot()
      if (!snapshot) return unconfiguredMainModelInfo()
      return modelInfo(snapshot)
    },
  }
}

async function waitForSpeechJob(
  scenarioJobs: NimiLocalAppAIConsumptionClient['scenarioJobs'],
  initial: Awaited<ReturnType<typeof scenarioJobs.submit>>['job'],
  signal: AbortSignal,
) {
  let job = initial
  const isTerminal = (status: string) =>
    status === 'completed' || status === 'failed' || status === 'canceled' || status === 'timeout'

  if (!isTerminal(job.status)) {
    if (signal.aborted) {
      await scenarioJobs.cancel(job.jobId, 'caller aborted')
      signal.throwIfAborted()
    }
    const subscription = await scenarioJobs.subscribe(job.jobId)
    const onAbort = () => {
      void subscription.cancel().catch(() => undefined)
      void scenarioJobs.cancel(job.jobId, 'caller aborted').catch(() => undefined)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    try {
      for await (const event of subscription) {
        job = event.job
        if (isTerminal(job.status)) break
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      await subscription.cancel().catch(() => undefined)
    }
    if (!isTerminal(job.status)) {
      const latest = await scenarioJobs.get(job.jobId)
      job = latest.job
    }
  }

  if (job.status !== 'completed') {
    const reasonCode = job.reasonCode || (job.status === 'canceled' ? 'AI_JOB_CANCELED' : 'AI_SPEECH_JOB_FAILED')
    const message = job.reasonDetail || `Speech job ${job.status}.`
    throw Object.assign(new Error(message), { reasonCode, traceId: job.traceId })
  }

  return job
}

async function runAudioTranscription(
  artifacts: Pick<NimiLocalAppAIConsumptionClient['artifacts'], 'uploadStream'>,
  scenarioJobs: NimiLocalAppAIConsumptionClient['scenarioJobs'],
  input: {
    readonly bytes: Uint8Array
    readonly mimeType: string
    readonly language: string
    readonly prompt: string
    readonly timestamps?: boolean
    readonly slotId?: string
  },
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const uploaded = await artifacts.uploadStream({
    body: input.bytes,
    mimeType: input.mimeType as Parameters<typeof artifacts.uploadStream>[0]['mimeType'],
    signal,
  })
  signal.throwIfAborted()
  const submitted = await scenarioJobs.submit({
    type: 'speech-transcribe',
    mimeType: input.mimeType,
    language: input.language,
    prompt: input.prompt,
    responseFormat: '',
    ...(input.timestamps === undefined ? {} : { timestamps: input.timestamps }),
    inputs: [{ role: 'source', ref: { artifactId: uploaded.artifactId }, mediaKind: 'audio' }],
  }, { selection: { slotId: input.slotId || 'transcribe' } })
  const job = await waitForSpeechJob(scenarioJobs, submitted.job, signal)
  const text = job.transcription?.text || ''
  return {
    jobId: job.jobId,
    text,
    language: job.transcription?.language || input.language || undefined,
    ...(job.transcription?.words?.length ? { words: job.transcription.words } : {}),
  }
}

export function serveNimiText(
  child: ChildProcess,
  ai: Pick<NimiLocalAppAIConsumptionClient, 'text' | 'artifacts'> & Partial<Pick<NimiLocalAppAIConsumptionClient, 'scenarioJobs'>>,
  models?: ReturnType<typeof createNimiModelCatalog>,
) {
  const { text, artifacts, scenarioJobs } = ai
  type Stream = Awaited<ReturnType<typeof text.streamTurn>>
  const active = new Map<string, {
    opened: Promise<Stream>
    iterator?: ReturnType<Stream[typeof Symbol.asyncIterator]>
    reading: boolean
  }>()
  const requestAborts = new Map<string, AbortController>()
  let closed = false
  const close = (id: string) => {
    const entry = active.get(id)
    active.delete(id)
    if (entry) void entry.opened.then(stream => stream.cancel()).catch(() => undefined)
    const abort = requestAborts.get(id)
    if (abort) {
      requestAborts.delete(id)
      abort.abort()
    }
  }
  function dispose(): void {
    closed = true
    for (const id of [...active.keys()]) close(id)
    for (const [id, abort] of [...requestAborts.entries()]) {
      requestAborts.delete(id)
      abort.abort()
    }
  }
  child.once('disconnect', dispose)
  const sendFailure = (id: string, reasonCode: string) => {
    if (child.connected && !closed) child.send({
      type: 'nimi-text-reply', id, error: { reasonCode, actionHint: 'restart_the_app_request' },
    }, () => undefined)
  }
  const accepts = (message: unknown): message is { type: 'nimi-text'; id: string; operation: unknown; input?: NimiLocalAppTextTurnInput } =>
    typeof message === 'object' && message !== null && 'type' in message && message.type === 'nimi-text'
    && 'id' in message && typeof message.id === 'string' && /^[0-9a-f-]{36}$/u.test(message.id) && 'operation' in message

  function receive(message: unknown): boolean {
    if (!accepts(message)) return false
    const { id, operation, input } = message
    if (closed || !child.connected) return true
    const reply = (result: object) => {
      if (child.connected && !closed) child.send({ type: 'nimi-text-reply', id, ...result }, () => undefined)
    }
    if (operation === 'model-list' && models) {
      void models.list().then(choices => reply({ choices }), error => reply({ error: extractNimiErrorFields(error) }))
      return true
    }
    if (operation === 'speech-route' && models && 'capability' in message
      && (message.capability === 'audio.transcribe' || message.capability === 'audio.synthesize')) {
      void models.speechRoute(message.capability).then(route => reply({ route }), error => reply({ error: extractNimiErrorFields(error) }))
      return true
    }
    if (operation === 'synthesize-audio' && scenarioJobs) {
      if (!('prompt' in message) || typeof message.prompt !== 'string' || !message.prompt.trim() || message.prompt.length > 5000
        || !('voice' in message) || typeof message.voice !== 'string' || !message.voice.trim() || message.voice.length > 128) {
        sendFailure(id, 'NIMI_SPEECH_TEXT_INVALID')
        return true
      }
      const { prompt, voice } = message
      const controller = new AbortController()
      requestAborts.set(id, controller)
      void (async () => {
        const submitted = await scenarioJobs.submit({
          type: 'speech-synthesize',
          text: prompt,
          language: '',
          audioFormat: '',
          emotion: '',
          voiceRef: { type: 'preset', id: voice },
          timingMode: 'none',
          voiceRenderHints: null,
        }, { selection: { slotId: 'speech' } })
        const job = await waitForSpeechJob(scenarioJobs, submitted.job, controller.signal)
        controller.signal.throwIfAborted()
        const artifact = job.artifacts.find(item => item.mimeType.startsWith('audio/'))
        if (!artifact) throw new Error('Nimi returned no synthesized audio.')
        const bytes = artifact.bytes.length ? artifact.bytes : (await artifacts.read(artifact.artifactId)).bytes
        reply({ audio: { data: Buffer.from(bytes).toString('base64'), mimeType: artifact.mimeType } })
      })().catch(error => reply({ error: extractNimiErrorFields(error) })).finally(() => requestAborts.delete(id))
      return true
    }
    if (operation === 'model-info' && models) {
      const ref = 'slotId' in message ? message.slotId : undefined
      if (ref !== undefined && (typeof ref !== 'string' || !SLOT_ID_PATTERN.test(ref))) {
        sendFailure(id, 'NIMI_CONFIGURATION_REFERENCE_INVALID')
        return true
      }
      void models.get(ref).then(info => reply({ modelInfo: info }), error => reply({ error: extractNimiErrorFields(error) }))
      return true
    }
    if (operation === 'upload-image') {
      const data = 'data' in message ? message.data : undefined
      const mimeType = 'mimeType' in message ? message.mimeType : undefined
      if (typeof data !== 'string' || !data || data.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)
        || (mimeType !== 'image/png' && mimeType !== 'image/jpeg' && mimeType !== 'image/webp' && mimeType !== 'image/gif')) {
        reply({ error: { reasonCode: 'NIMI_IMAGE_INPUT_INVALID' } })
        return true
      }
      const controller = new AbortController()
      requestAborts.set(id, controller)
      void artifacts.uploadStream({ body: Buffer.from(data, 'base64'), mimeType, signal: controller.signal }).then(
        result => reply({ artifactId: result.artifactId }),
        error => reply({ error: extractNimiErrorFields(error) }),
      ).finally(() => requestAborts.delete(id))
      return true
    }
    if (operation === 'transcribe-audio') {
      if (!scenarioJobs) {
        reply({ error: { reasonCode: 'NIMI_AUDIO_TRANSCRIBE_UNAVAILABLE', message: 'Audio transcription is unavailable in this Nimi runtime session.' } })
        return true
      }
      const data = 'data' in message ? message.data : undefined
      const mimeType = 'mimeType' in message ? message.mimeType : undefined
      const language = 'language' in message && typeof message.language === 'string' ? message.language : ''
      const prompt = 'prompt' in message && typeof message.prompt === 'string' ? message.prompt : ''
      const timestamps = 'timestamps' in message && typeof message.timestamps === 'boolean' ? message.timestamps : undefined
      const rawSlotId = 'slotId' in message ? message.slotId : undefined
      if (rawSlotId !== undefined && (typeof rawSlotId !== 'string' || !SLOT_ID_PATTERN.test(rawSlotId))) {
        reply({ error: { reasonCode: 'NIMI_CONFIGURATION_REFERENCE_INVALID', message: 'Invalid Nimi slot identifier.' } })
        return true
      }
      if (typeof data !== 'string' || !data || data.length > 4 * Math.ceil(MAX_AUDIO_BYTES / 3)
        || typeof mimeType !== 'string' || !ALLOWED_AUDIO_MIME_TYPES.has(mimeType.toLowerCase())) {
        reply({ error: { reasonCode: 'NIMI_AUDIO_INPUT_INVALID', message: 'Unsupported or oversized audio input (max 25 MiB).' } })
        return true
      }
      const bytes = Buffer.from(data, 'base64')
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_AUDIO_BYTES) {
        reply({ error: { reasonCode: 'NIMI_AUDIO_INPUT_INVALID', message: 'Audio input must be between 1 byte and 25 MiB.' } })
        return true
      }
      const controller = new AbortController()
      requestAborts.set(id, controller)
      void runAudioTranscription(artifacts, scenarioJobs, {
        bytes,
        mimeType: mimeType.toLowerCase(),
        language,
        prompt,
        ...(timestamps === undefined ? {} : { timestamps }),
        ...(rawSlotId ? { slotId: rawSlotId } : {}),
      }, controller.signal).then(
        (transcription) => {
          requestAborts.delete(id)
          reply({ transcription })
        },
        (error) => {
          requestAborts.delete(id)
          reply({ error: extractNimiErrorFields(error) })
        },
      )
      return true
    }
    if (operation === 'close') { close(id); return true }
    const send = (replyPayload: object) => {
      if (child.connected && !closed && active.has(id)) child.send({ type: 'nimi-text-reply', id, ...replyPayload }, (error) => {
        if (error) close(id)
      })
    }
    const fail = (error: unknown) => {
      send({ error: extractNimiErrorFields(error) })
      close(id)
    }
    if (operation === 'open' && !active.has(id) && input !== undefined) {
      if (active.size >= 8) {
        sendFailure(id, 'NIMI_TEXT_CAPACITY_EXCEEDED')
        return true
      }
      const opened = Promise.resolve().then(() => text.streamTurn(input))
      active.set(id, { opened, reading: false })
      void opened.then(() => send({ opened: true }), fail)
    } else if (operation === 'next') {
      const entry = active.get(id)
      if (entry && !entry.reading) {
        entry.reading = true
        void (async () => {
          const stream = await entry.opened
          entry.iterator ??= stream[Symbol.asyncIterator]()
          const event = await entry.iterator.next()
          entry.reading = false
          if (event.done) { send({ done: true }); active.delete(id) }
          else send({ event: event.value })
        })().catch(fail)
      } else {
        sendFailure(id, 'NIMI_TEXT_STREAM_INVALID')
      }
    } else {
      sendFailure(id, 'NIMI_TEXT_REQUEST_INVALID')
    }
    return true
  }
  return { receive, dispose }
}
