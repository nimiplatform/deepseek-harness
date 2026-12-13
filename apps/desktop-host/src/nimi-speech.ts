/** Bind the optional Desktop dictation and read-aloud services to the active Nimi account. */
import decodeMp3 from '@audio/decode-mp3'
import type { Context } from '@deepseek-ai/cordis'
import type { SpeechProviderId } from '@deepseek-ai/dsh-experimental-speech-to-text'
import type { SynthesisProviderId } from '@deepseek-ai/dsh-text-to-speech'
import { nimiSpeechLocation, synthesizeNimiAudio, transcribeNimiAudio } from './nimi-text-client.ts'

/** Extract the PCM stream required by DSH from the Runtime WAV artifact. */
export function readSpeechPcm(wave: Buffer): Uint8Array {
  if (wave.toString('ascii', 0, 4) !== 'RIFF' || wave.toString('ascii', 8, 12) !== 'WAVE'
    || wave.length < 12 || wave.readUInt32LE(4) + 8 !== wave.length) throw new Error('Nimi returned an invalid WAV file.')
  let channels = 0, rate = 0
  for (let offset = 12; offset + 8 <= wave.length;) {
    const chunk = wave.toString('ascii', offset, offset + 4)
    const size = wave.readUInt32LE(offset + 4)
    const data = offset + 8
    if (data + size > wave.length) throw new Error('Nimi returned a truncated WAV chunk.')
    if (chunk === 'fmt ') {
      if (size < 16 || wave.readUInt16LE(data) !== 1 || wave.readUInt16LE(data + 14) !== 16)
        throw new Error('Nimi speech playback requires PCM16 WAV audio.')
      channels = wave.readUInt16LE(data + 2)
      rate = wave.readUInt32LE(data + 4)
    }
    if (chunk === 'data' && rate && channels && size && size % (channels * 2) === 0) {
      if (channels === 1 && rate === 24000) return wave.subarray(data, data + size)
      return playbackPcm(size / (channels * 2), rate, (index) => {
        let sum = 0
        const frame = data + index * channels * 2
        for (let i = 0; i < channels; i++) sum += wave.readInt16LE(frame + i * 2) / 32768
        return sum / channels
      })
    }
    offset = data + size + size % 2
  }
  throw new Error('Nimi returned no complete PCM audio.')
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'nimi/speech-config-changed'(): void
  }
}

type SpeechLocation = 'host-local' | 'cloud'

/** Replace a provider when Home changes its readiness or disclosure location. */
function followRoute(scope: Context, capability: 'audio.transcribe' | 'audio.synthesize',
  register: (location: SpeechLocation) => () => Promise<void>): void {
  let revision = 0
  let active: { location: SpeechLocation; dispose: () => Promise<void> } | undefined
  const refresh = async (): Promise<void> => {
    const current = ++revision
    const location = await nimiSpeechLocation(capability).catch((error: unknown) => {
      if (current === revision) console.error('Nimi speech configuration unavailable', capability, error)
      return null
    })
    if (current !== revision || active?.location === location) return
    const old = active
    active = undefined
    await old?.dispose()
    if (current === revision && location) active = { location, dispose: register(location) }
  }
  scope.on('nimi/speech-config-changed', refresh)
  scope.effect(() => {
    void refresh()
    return () => { revision++; return active?.dispose() }
  }, 'desktop-host: Nimi speech route')
}

/** Decode the completed model artifact into DSH's mono 24 kHz playback frames. */
export async function decodeSpeech(bytes: Buffer, mimeType: string): Promise<Uint8Array> {
  if (['audio/wav', 'audio/wave', 'audio/x-wav'].includes(mimeType)) return readSpeechPcm(bytes)
  if (!['audio/mpeg', 'audio/mp3'].includes(mimeType)) throw new Error(`Unsupported Nimi speech format: ${mimeType}`)
  const { channelData, sampleRate } = await decodeMp3(bytes)
  const samples = channelData[0]?.length ?? 0
  if (samples === 0 || sampleRate <= 0) throw new Error('Nimi returned empty MP3 audio.')
  return playbackPcm(samples, sampleRate, (index) => {
    let sum = 0
    for (const channel of channelData) sum += channel[index] as number
    return sum / channelData.length
  })
}

function playbackPcm(samples: number, rate: number, sample: (index: number) => number): Buffer {
  const count = Math.floor(samples * 24000 / rate)
  const output = Buffer.alloc(count * 2)
  for (let i = 0; i < count; i++) {
    const at = i * rate / 24000
    const left = Math.floor(at), right = Math.min(left + 1, samples - 1)
    const value = sample(left) * (1 - at + left) + sample(right) * (at - left)
    output.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), i * 2)
  }
  return output
}

/** Optional services are activated by their upstream plugin switches. */
export function installNimiSpeech(ctx: Context): void {
  ctx.inject(['speechToText'], (scope) => {
    followRoute(scope, 'audio.transcribe', location => scope.speechToText.register({
      info: { id: 'nimi-asr' as SpeechProviderId, name: 'Nimi Home', location, languages: ['auto'] },
      async transcribe(input, signal) {
        const started = performance.now()
        const { text } = await transcribeNimiAudio({ data: input.audio, mimeType: 'audio/wav',
          ...(input.language === 'auto' ? {} : { language: input.language }) }, signal)
        return { text, audioSeconds: (input.audio.byteLength - 44) / 32000, inferenceSeconds: (performance.now() - started) / 1000 }
      },
    }))
  })
  ctx.inject(['textToSpeech'], (scope) => {
    followRoute(scope, 'audio.synthesize', location => scope.textToSpeech.register({
      info: { id: 'nimi-tts' as SynthesisProviderId, name: 'Nimi Home', location, voices: [], acceptsPresetName: true,
        maxCharacters: 5000, audio: { encoding: 'pcm-s16le', sampleRate: 24000 } },
      async *synthesize(input, signal) {
        const { bytes, mimeType } = await synthesizeNimiAudio(input.text, input.voice, signal)
        signal.throwIfAborted()
        yield await decodeSpeech(bytes, mimeType)
      },
    }))
  })
}
