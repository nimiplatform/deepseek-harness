/** Move approved copies between the account's Nimi assets and the desktop worker. */
import { createHash, randomUUID } from 'node:crypto'
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main'
import type { NimiIntegrationCall } from '@nimiplatform/sdk/app'

type Services = Pick<NimiElectronAppBusinessServices, 'integration' | 'storage'>
type Endpoint = NonNullable<Parameters<Services['integration']['invoke']>[0]['asset']>
const LIMIT = 32 * 1024 * 1024
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')

interface Pending {
  readonly targetRef: string
  readonly operation: string
  readonly endpoint: Endpoint
}

/** One bridge owns the temporary paths. Worker JSON never chooses a storage path. */
export class NimiFileTransfers {
  private readonly pending = new Map<string, Pending>()
  private readonly lifetime = new AbortController()
  private readonly services: Services

  constructor(services: Services) {
    this.services = services
  }

  private async prepare(value: unknown): Promise<Endpoint> {
    const relativePath = 'integration-files/' + randomUUID()
    if (typeof value !== 'object' || !value || !('direction' in value)) throw Error('Expected transfer')
    if (value.direction === 'to-consumer') return { relativePath }
    if (
      value.direction !== 'to-provider' ||
      !('data' in value) ||
      typeof value.data !== 'string' ||
      !value.data ||
      value.data.length > Math.ceil(LIMIT / 3) * 4 ||
      !('mediaType' in value) ||
      typeof value.mediaType !== 'string' ||
      !('sha256' in value) ||
      typeof value.sha256 !== 'string'
    )
      throw Error('Invalid selected file')
    const body = Buffer.from(value.data, 'base64')
    if (body.length > LIMIT || body.toString('base64') !== value.data || digest(body) !== value.sha256) {
      throw Error('Attachment integrity check failed')
    }
    const { sha256, sizeBytes } = await this.services.storage.assets.write({
      relativePath,
      mediaType: value.mediaType,
      body,
      overwrite: false,
    })
    return { relativePath, source: { sha256, sizeBytes, mediaType: value.mediaType } }
  }

  /** Dispatch exactly once. Preserve the temporary asset through pending receipts. */
  async invoke(targetRef: string, operation: string, inputJson: string, transfer: unknown) {
    const { integration } = this.services
    if (transfer === undefined) return { call: await integration.invoke({ targetRef, operation, inputJson }) }
    const endpoint = await this.prepare(transfer)
    let call: NimiIntegrationCall
    try {
      this.lifetime.signal.throwIfAborted()
      call = await integration.invoke({ targetRef, operation, inputJson, asset: endpoint })
      this.lifetime.signal.throwIfAborted()
    } catch (error) {
      await this.remove(endpoint)
      throw error
    }
    this.pending.set(call.callId, { targetRef, operation, endpoint })
    return this.observe(call)
  }

  /** Only the original call can yield the returned image, never a provider-supplied path. */
  async observe(call: NimiIntegrationCall): Promise<{ call: NimiIntegrationCall; image?: string }> {
    const entry = this.pending.get(call.callId)
    if (!entry || call.status === 'accepted' || call.status === 'unconfirmed') return { call }
    if (entry.targetRef !== call.targetRef || entry.operation !== call.operation) throw Error('Receipt mismatch')
    const { endpoint } = entry
    if (!endpoint.source && call.status === 'completed' && !call.errorCode) {
      const { asset, body } = await this.services.storage.assets.read({ relativePath: endpoint.relativePath })
      if (asset.mediaType !== 'image/png' || asset.sizeBytes < pngSignature.length || asset.sizeBytes > LIMIT) {
        throw Error('Expected a PNG report')
      }
      const bytes = Buffer.alloc(asset.sizeBytes)
      let offset = 0
      for await (const chunk of body) {
        this.lifetime.signal.throwIfAborted()
        bytes.set(chunk, offset)
        offset += chunk.length
      }
      if (
        offset !== asset.sizeBytes ||
        !bytes.subarray(0, 8).equals(pngSignature) ||
        asset.sha256 !== digest(bytes)
      ) {
        throw Error('Invalid PNG report')
      }
      this.lifetime.signal.throwIfAborted()
      return { call, image: bytes.toString('base64') }
    }
    await this.release(call.callId)
    return { call }
  }

  /** Release a report only after the worker has saved its local copy. */
  async release(callId: string): Promise<void> {
    const pending = this.pending.get(callId)
    if (!pending) return
    this.pending.delete(callId)
    await this.remove(pending.endpoint)
  }

  private async remove(endpoint: Endpoint): Promise<void> {
    await this.services.storage.assets.remove(endpoint.relativePath).catch(() => undefined)
  }

  dispose(): void {
    this.lifetime.abort()
    for (const id of this.pending.keys()) void this.release(id)
  }
}
