import { describe, expect, it } from 'vitest'
import { decodeSpeech } from '../src/nimi-speech.ts'

// Twenty milliseconds of a generated 440 Hz tone, MPEG layer III at 24 kHz.
const tone = Buffer.from('SUQzBAAAAAAAIlRTU0UAAAAOAAADTGF2ZjYyLjMuMTAwAAAAAAAAAAAAAAD/84TAAAAAAAAAAAAASW5mbwAAAA8AAAADAAABUAC2tra2tra2tra2tra2tra2tra2tra2tra2tra2tra2trbb29vb29vb29vb29vb29vb29vb29vb29vb29vb29vb29v///////////////////////////////////////////8AAAAATGF2YzYyLjExAAAAAAAAAAAAAAAAJAKgAAAAAAAAAVBdvAGnAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/8yTEAAZgAtEZQQADxbt3AADw8P8DDw9P4AACPzDw8P//AHf4ePWtTf+FdfQsh8T/8yTECQmglrwBmBAAiczxL1+qbnxCbUpWwEED/wqCX4qEm/KioS/lWCy1cBku+/7/8yTEBQcwBq5ZwAABABsVwUwFYsBLgXwoFBTeHf/hTv/h3/8JTEFNRTMuMTAwVVU=', 'base64')

describe('Nimi read-aloud audio', () => {
  it('delivers non-silent PCM samples from a completed MPEG artifact', async () => {
    const pcm = await decodeSpeech(tone, 'audio/mpeg')
    expect(pcm.length % 2).toBe(0)
    expect(pcm.some(byte => byte !== 0)).toBe(true)
  })
  it('refuses mismatched playback formats', async () => {
    await expect(decodeSpeech(tone, 'audio/wav')).rejects.toThrow('invalid WAV')
    await expect(decodeSpeech(tone, 'application/json')).rejects.toThrow('Unsupported')
  })
})
