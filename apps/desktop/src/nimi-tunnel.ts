/** Mode-2 `pc-app-tunnel` loopback HTTP server exposing allowlisted `/api/dsh/*` routes to the Nimi Web companion. */
import { randomUUID } from 'node:crypto'
import http, { type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  REMOTE_TUNNEL_STREAM_KIND,
  matchTunnelRoute,
  type RemoteTunnelRouteRule,
} from '@nimiplatform/kit/shell/electron/main'

export type NimiSessionWorkerRpc = <T = unknown>(
  operation: string,
  payload?: unknown,
  signal?: AbortSignal,
  timeoutMs?: number,
) => Promise<T>

export type NimiDshManifestTunnelRoute = Readonly<{
  path: string
  methods?: readonly string[]
  kind: 'http' | 'websocket'
}>

/**
 * Canonical pc-app-tunnel route allowlist for Nimi DSH.
 * Must stay 1:1 with `remote_access.routes` in `nimi-app/nimi.app.yaml`.
 */
export const NIMI_DSH_MANIFEST_TUNNEL_ROUTES: readonly NimiDshManifestTunnelRoute[] = Object.freeze([
  { path: '/api/dsh/health', methods: ['GET'], kind: 'http' },
  { path: '/api/dsh/sessions', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/dsh/sessions/:sessionId/history', methods: ['GET'], kind: 'http' },
  { path: '/api/dsh/sessions/:sessionId/submit', methods: ['POST'], kind: 'http' },
  { path: '/api/dsh/sessions/:sessionId/inputs/:requestId/status', methods: ['GET'], kind: 'http' },
  { path: '/api/dsh/sessions/:sessionId/inputs/:requestId/answer', methods: ['GET'], kind: 'http' },
  { path: '/api/dsh/sessions/:sessionId/inputs/:requestId/stop', methods: ['POST'], kind: 'http' },
  { path: '/api/dsh/sessions/:sessionId/progress', methods: ['GET'], kind: 'http' },
  { path: '/api/dsh/sessions/:sessionId/decision', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/dsh/sessions/:sessionId/files', methods: ['GET'], kind: 'http' },
  { path: '/api/dsh/sessions/:sessionId/files/upload', methods: ['POST'], kind: 'http' },
  { path: '/api/dsh/sessions/:sessionId/files/download', methods: ['POST'], kind: 'http' },
])

export const NIMI_DSH_TUNNEL_ROUTES: readonly RemoteTunnelRouteRule[] = Object.freeze(
  NIMI_DSH_MANIFEST_TUNNEL_ROUTES.map(entry => Object.freeze({
    path: entry.path,
    methods: Object.freeze(entry.kind === 'websocket' ? [] : [...(entry.methods ?? [])]),
    websocket: entry.kind === 'websocket',
  })),
)

export type NimiDshTunnelServer = Readonly<{
  baseUrl: string
  close: () => Promise<void>
}>

const REJECTED_BROWSER_HEADERS = new Set(['origin', 'referer', 'cookie', 'authorization'])
const MAX_JSON_BODY_BYTES = 48 * 1024 * 1024
const MAX_SUBMIT_TEXT_BYTES = 64 * 1024
const MAX_ASSET_BYTES = 32 * 1024 * 1024
const MAX_FEEDBACK_CHARS = 4_000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const SLOT_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/u

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  return remoteAddress === '127.0.0.1' || remoteAddress === '::ffff:127.0.0.1'
}

function hasForbiddenBrowserHeader(headers: IncomingHttpHeaders): boolean {
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase()
    if (REJECTED_BROWSER_HEADERS.has(lower) || lower.startsWith('sec-fetch-')) {
      return true
    }
  }
  return false
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  if (res.writableEnded) return
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(payload)
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    total += buf.byteLength
    if (total > MAX_JSON_BODY_BYTES) {
      throw Object.assign(new Error('Request body exceeds limit.'), { statusCode: 413 })
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks, total).toString('utf8').trim()
  if (!text) return {}
  const parsed: unknown = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('Request body must be a JSON object.'), { statusCode: 400 })
  }
  return parsed as Record<string, unknown>
}

function parseNonNegInt(raw: string | null): number | undefined {
  if (raw === null || raw === '') return undefined
  if (!/^\d+$/u.test(raw)) {
    throw Object.assign(new Error('Expected a non-negative integer parameter.'), { statusCode: 400 })
  }
  const num = Number(raw)
  if (!Number.isSafeInteger(num) || num < 0) {
    throw Object.assign(new Error('Expected a non-negative integer parameter.'), { statusCode: 400 })
  }
  return num
}

function requireUuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value.trim())) {
    throw Object.assign(new Error(`${label} must be a valid UUID.`), { statusCode: 400 })
  }
  return value.trim()
}

export async function createNimiDshTunnelServer(
  rpc: NimiSessionWorkerRpc,
  scopeSignal: AbortSignal,
): Promise<NimiDshTunnelServer> {
  let boundHost = ''
  let closed = false

  const dispatch = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (closed || scopeSignal.aborted) {
      writeJson(res, 503, { error: 'Nimi DSH session is unavailable.' })
      return
    }
    if (
      !isLoopbackAddress(req.socket.remoteAddress)
      || !boundHost
      || req.headers.host !== boundHost
      || hasForbiddenBrowserHeader(req.headers)
    ) {
      writeJson(res, 403, { error: 'Forbidden tunnel request.' })
      return
    }
    const method = (req.method ?? 'GET').toUpperCase()
    const pathAndQuery = req.url ?? ''
    if (!matchTunnelRoute(NIMI_DSH_TUNNEL_ROUTES, REMOTE_TUNNEL_STREAM_KIND.HTTP, method, pathAndQuery)) {
      writeJson(res, 403, { error: 'Route forbidden by Nimi tunnel allowlist.' })
      return
    }

    const url = new URL(pathAndQuery, `http://${boundHost}`)
    const pathname = url.pathname
    const segs = pathname.split('/').filter(Boolean).map(decodeURIComponent)

    try {
      if (method === 'GET' && pathname === '/api/dsh/health') {
        writeJson(res, 200, { ok: true })
        return
      }
      if (method === 'GET' && pathname === '/api/dsh/sessions') {
        const offset = parseNonNegInt(url.searchParams.get('offset'))
        const result = await rpc('remote.session.list', { ...(offset === undefined ? {} : { offset }) }, scopeSignal)
        writeJson(res, 200, result)
        return
      }
      if (method === 'POST' && pathname === '/api/dsh/sessions') {
        const body = await readJsonBody(req)
        const requestId = requireUuid(body.requestId, 'requestId')
        const rawSlot = typeof body.slotId === 'string' ? body.slotId.trim() : typeof body.configRef === 'string' ? body.configRef.trim() : undefined
        if (rawSlot !== undefined && !SLOT_ID_RE.test(rawSlot)) {
          throw Object.assign(new Error('Invalid slotId.'), { statusCode: 400 })
        }
        const result = await rpc('remote.session.create', {
          requestId,
          ...(rawSlot ? { configRef: rawSlot } : {}),
        }, scopeSignal)
        writeJson(res, 200, result)
        return
      }

      // All remaining routes are `/api/dsh/sessions/:sessionId/...`
      const sessionId = segs[3]
      if (!sessionId) {
        writeJson(res, 404, { error: 'Not found.' })
        return
      }

      if (method === 'GET' && segs.length === 5 && segs[4] === 'history') {
        const cursor = parseNonNegInt(url.searchParams.get('cursor'))
        const limit = parseNonNegInt(url.searchParams.get('limit'))
        if (limit !== undefined && (limit < 1 || limit > 50)) {
          throw Object.assign(new Error('limit must be between 1 and 50.'), { statusCode: 400 })
        }
        const result = await rpc('remote.session.getHistory', {
          sessionId,
          ...(cursor === undefined ? {} : { cursor }),
          ...(limit === undefined ? {} : { limit }),
        }, scopeSignal)
        writeJson(res, 200, result)
        return
      }

      if (method === 'POST' && segs.length === 5 && segs[4] === 'submit') {
        const body = await readJsonBody(req)
        const requestId = requireUuid(body.requestId, 'requestId')
        const text = typeof body.text === 'string' ? body.text : ''
        if (!text.trim() || Buffer.byteLength(text, 'utf8') > MAX_SUBMIT_TEXT_BYTES) {
          throw Object.assign(new Error('text must be non-empty and at most 64 KiB.'), { statusCode: 400 })
        }
        const result = await rpc('remote.session.submit', { sessionId, requestId, text }, scopeSignal)
        writeJson(res, 200, result)
        return
      }

      if (segs.length === 7 && segs[4] === 'inputs') {
        const requestId = requireUuid(segs[5], 'requestId')
        const action = segs[6]
        if (method === 'GET' && action === 'status') {
          const result = await rpc('remote.session.inputStatus', { sessionId, requestId }, scopeSignal)
          writeJson(res, 200, result)
          return
        }
        if (method === 'GET' && action === 'answer') {
          const result = await rpc('remote.session.readAnswer', { sessionId, requestId }, scopeSignal)
          writeJson(res, 200, result)
          return
        }
        if (method === 'POST' && action === 'stop') {
          const result = await rpc('remote.session.stopInput', { sessionId, requestId }, scopeSignal)
          writeJson(res, 200, result)
          return
        }
      }

      if (method === 'GET' && segs.length === 5 && segs[4] === 'progress') {
        const result = await rpc('remote.session.observeProgress', { sessionId }, scopeSignal)
        writeJson(res, 200, result)
        return
      }

      if (segs.length === 5 && segs[4] === 'decision') {
        if (method === 'GET') {
          const result = await rpc('remote.session.reviewDecision', { sessionId }, scopeSignal)
          writeJson(res, 200, result)
          return
        }
        if (method === 'POST') {
          const body = await readJsonBody(req)
          const taskId = typeof body.taskId === 'string' && body.taskId.trim() ? body.taskId.trim() : ''
          const revision = typeof body.revision === 'number' && Number.isSafeInteger(body.revision) && body.revision >= 0 ? body.revision : undefined
          if (!taskId || revision === undefined || typeof body.allow !== 'boolean') {
            throw Object.assign(new Error('taskId, revision, and allow are required.'), { statusCode: 400 })
          }
          const feedback = typeof body.feedback === 'string' ? body.feedback.slice(0, MAX_FEEDBACK_CHARS) : undefined
          const result = await rpc('remote.session.resolveDecision', {
            sessionId,
            taskId,
            revision,
            allow: body.allow,
            ...(feedback === undefined ? {} : { feedback }),
          }, scopeSignal)
          writeJson(res, 200, result)
          return
        }
      }

      if (method === 'GET' && segs.length === 5 && segs[4] === 'files') {
        const folder = url.searchParams.get('folder') ?? undefined
        const offset = parseNonNegInt(url.searchParams.get('offset'))
        const result = await rpc('remote.session.listFiles', {
          sessionId,
          ...(folder ? { folder } : {}),
          ...(offset === undefined ? {} : { offset }),
        }, scopeSignal)
        writeJson(res, 200, result)
        return
      }

      if (method === 'POST' && segs.length === 6 && segs[4] === 'files' && segs[5] === 'upload') {
        const body = await readJsonBody(req)
        const dataBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64 : ''
        const mediaType = typeof body.mediaType === 'string' && body.mediaType.trim() ? body.mediaType.trim() : 'application/octet-stream'
        const bytes = Buffer.from(dataBase64, 'base64')
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_ASSET_BYTES) {
          throw Object.assign(new Error('Attachment must be non-empty and at most 32 MiB.'), { statusCode: 400 })
        }
        await rpc('remote.session.checkAttachmentWorkspace', { sessionId }, scopeSignal)
        const fileId = randomUUID()
        await rpc('remote.session.materializeAttachment', {
          sessionId,
          fileId,
          mediaType,
          dataBase64: bytes.toString('base64'),
        }, scopeSignal)
        writeJson(res, 200, { fileId })
        return
      }

      if (method === 'POST' && segs.length === 6 && segs[4] === 'files' && segs[5] === 'download') {
        const body = await readJsonBody(req)
        const fileId = body.fileId === undefined ? undefined : requireUuid(body.fileId, 'fileId')
        const ref = typeof body.ref === 'string' && body.ref.trim() ? body.ref.trim() : undefined
        if (!fileId && !ref) {
          throw Object.assign(new Error('Either fileId or ref is required.'), { statusCode: 400 })
        }
        const read = await rpc<{
          readonly fileId: string
          readonly name: string
          readonly mediaType: string
          readonly sizeBytes: number
          readonly dataBase64: string
        }>('remote.session.readFile', {
          sessionId,
          ...(fileId ? { fileId } : {}),
          ...(ref ? { ref } : {}),
        }, scopeSignal)
        if (read.sizeBytes > MAX_ASSET_BYTES) {
          throw Object.assign(new Error('Result file exceeds 32 MiB limit.'), { statusCode: 413 })
        }
        writeJson(res, 200, read)
        return
      }

      writeJson(res, 404, { error: 'Route not found.' })
    } catch (error) {
      const statusCode = typeof (error as { statusCode?: unknown })?.statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500
      writeJson(res, statusCode, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  const server: Server = http.createServer((req, res) => {
    void dispatch(req, res)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const address = server.address() as AddressInfo | null
  if (!address || typeof address === 'string' || !address.port) {
    server.close()
    throw new Error('Nimi DSH tunnel server failed to bind loopback port.')
  }
  boundHost = `127.0.0.1:${address.port}`

  return Object.freeze({
    baseUrl: `http://${boundHost}`,
    close: async () => {
      if (closed) return
      closed = true
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections()
      }
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  })
}
