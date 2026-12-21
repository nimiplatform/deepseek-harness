import http from 'node:http'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import yaml from 'js-yaml'
import { REMOTE_TUNNEL_STREAM_KIND, matchTunnelRoute } from '@nimiplatform/kit/shell/electron/main'
import {
  NIMI_DSH_MANIFEST_TUNNEL_ROUTES,
  NIMI_DSH_TUNNEL_ROUTES,
  createNimiDshTunnelServer,
} from '../src/nimi-tunnel.ts'

function rawHttpRequest(
  baseUrl: string,
  reqPath: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; body: string }> {
  const target = new URL(baseUrl)
  return new Promise((resolvePromise, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: Number(target.port),
        method: options.method ?? 'GET',
        path: reqPath,
        headers: {
          ...(options.body ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(options.body)) } : {}),
          ...(options.headers ?? {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    if (options.body) req.write(options.body)
    req.end()
  })
}

describe('Nimi DSH pc-app-tunnel server and allowlist', () => {
  const closers: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()!()
    }
  })

  it('stays 1:1 synchronized with nimi-app/nimi.app.yaml remote_access.routes and enforces tunnel-only app_access', () => {
    const manifestPath = resolve(import.meta.dirname, '../../../nimi-app/nimi.app.yaml')
    const manifest = yaml.load(readFileSync(manifestPath, 'utf8')) as {
      schema_version?: number
      app_access?: string[]
      remote_access?: { mode?: string; routes?: Array<{ path: string; methods?: string[]; kind?: string }> }
    }
    expect(manifest.schema_version).toBe(2)
    expect(manifest.app_access).toContain('remote.tunnel')
    expect(manifest.app_access).toContain('integration.consume')
    expect(manifest.app_access).not.toContain('integration.provide')
    expect(manifest.remote_access?.mode).toBe('pc-app-tunnel')
    expect(manifest.remote_access?.routes).toEqual(NIMI_DSH_MANIFEST_TUNNEL_ROUTES)
  })

  it('strictly blocks privileged, admin, system, mcp, and unlisted routes', () => {
    const blocked = [
      ['GET', '/api/admin/users'],
      ['GET', '/api/system/env'],
      ['GET', '/api/mcp/servers'],
      ['GET', '/api/v1/models'],
      ['DELETE', '/api/dsh/sessions'],
      ['GET', '/api/dsh/sessions/../admin'],
    ] as const
    for (const [method, route] of blocked) {
      expect(matchTunnelRoute(NIMI_DSH_TUNNEL_ROUTES, REMOTE_TUNNEL_STREAM_KIND.HTTP, method, route)).toBe(false)
    }
    expect(matchTunnelRoute(NIMI_DSH_TUNNEL_ROUTES, REMOTE_TUNNEL_STREAM_KIND.HTTP, 'GET', '/api/dsh/sessions')).toBe(true)
    expect(matchTunnelRoute(NIMI_DSH_TUNNEL_ROUTES, REMOTE_TUNNEL_STREAM_KIND.HTTP, 'POST', '/api/dsh/sessions/s1/submit')).toBe(true)
  })

  it('accepts a request id alone when opening a remote conversation', async () => {
    const rpc = vi.fn(async () => ({ id: 'created' }))
    const server = await createNimiDshTunnelServer(rpc as never, new AbortController().signal)
    closers.push(server.close)
    const requestId = '00000000-0000-4000-8000-000000000001'
    const post = (extra: object, query = '') => rawHttpRequest(server.baseUrl, '/api/dsh/sessions' + query, {
      method: 'POST', body: JSON.stringify({ requestId, ...extra }),
    })
    for (const override of [{ slotId: 'main' }, { slotId: 'speech' }, { configRef: 'configured' }, { slotId: null }]) {
      expect((await post(override)).status).toBe(400)
    }
    expect((await post({}, '?slotId=other')).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
    expect((await post({})).status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('remote.session.create', { requestId }, expect.any(AbortSignal))
  })

  it('dispatches allowlisted routes to worker RPC and rejects browser CSRF headers', async () => {
    const rpc = vi.fn(async (op: string, payload?: unknown) => {
      if (op === 'remote.session.list') return { sessions: [{ id: 's1', title: 'Demo' }], nextOffset: null }
      return { op, payload }
    })
    const server = await createNimiDshTunnelServer(rpc as never, new AbortController().signal)
    closers.push(server.close)

    const ok = await rawHttpRequest(server.baseUrl, '/api/dsh/sessions')
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.body)).toEqual({ sessions: [{ id: 's1', title: 'Demo' }], nextOffset: null })
    expect(rpc).toHaveBeenCalledWith('remote.session.list', {}, expect.any(AbortSignal))

    const csrf = await rawHttpRequest(server.baseUrl, '/api/dsh/sessions', {
      headers: { Origin: 'https://evil.example' },
    })
    expect(csrf.status).toBe(403)

    const unlisted = await rawHttpRequest(server.baseUrl, '/api/system/env')
    expect(unlisted.status).toBe(403)
  })

  it('rejects requests immediately with 503 once the session scope signal aborts', async () => {
    const controller = new AbortController()
    const rpc = vi.fn(async () => ({ sessions: [], nextOffset: null }))
    const server = await createNimiDshTunnelServer(rpc as never, controller.signal)
    closers.push(server.close)

    expect((await rawHttpRequest(server.baseUrl, '/api/dsh/health')).status).toBe(200)
    controller.abort()

    const afterAbort = await rawHttpRequest(server.baseUrl, '/api/dsh/sessions')
    expect(afterAbort.status).toBe(503)
    expect(rpc).not.toHaveBeenCalled()
  })
})
