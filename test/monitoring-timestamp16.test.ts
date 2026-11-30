import { describe, expect, it } from 'vitest'
import FitParser, { FitBaseType, FitEncoder } from '../src/fit-parser.js'

const FIT_EPOCH_SECONDS = 631065600

// A monitoring file: one message with a full timestamp, then heart-rate
// samples that carry only its low 16 bits (timestamp16).
async function parseMonitoring(reference: number, samples: number[]) {
  const encoder = new FitEncoder()
  encoder.writeMessage(0, [
    { number: 0, size: 1, baseType: FitBaseType.Enum, value: 32 },
  ])
  encoder.writeMessage(
    55,
    [{ number: 253, size: 4, baseType: FitBaseType.Uint32, value: reference }],
    1,
  )
  samples.forEach((timestamp16, index) => {
    encoder.writeMessage(
      55,
      [
        { number: 26, size: 2, baseType: FitBaseType.Uint16, value: timestamp16 },
        { number: 27, size: 1, baseType: FitBaseType.Uint8, value: 60 + index },
      ],
      2,
    )
  })
  const parsed = await new FitParser({ force: false, strict: true }).parseAsync(
    encoder.close().buffer,
  )
  return parsed.monitors ?? []
}

// Seconds between a decoded timestamp and the reference, undefined when the
// message has no timestamp.
function secondsAfter(reference: number, timestamp: unknown) {
  return timestamp instanceof Date
    ? timestamp.getTime() / 1000 - FIT_EPOCH_SECONDS - reference
    : undefined
}

describe('monitoring timestamp16', () => {
  it('gives a timestamp to a sample whose timestamp16 is zero', async () => {
    // The low 16 bits of the reference are 0xFFF0, so a sample taken 16
    // seconds later has timestamp16 = 0.
    const reference = 0x4000FFF0
    const monitors = await parseMonitoring(reference, [0xFFFA, 0x0000, 0x0005])

    expect(monitors.map(message => message.heart_rate)).toEqual([
      undefined,
      60,
      61,
      62,
    ])
    expect(monitors.map(message => message.timestamp16)).toEqual([
      undefined,
      0xFFFA,
      0,
      5,
    ])
    expect(
      monitors.map(message => secondsAfter(reference, message.timestamp)),
    ).toEqual([0, 10, 16, 21])
  })

  it('reads a zero timestamp16 as no time passed when the reference ends in zero', async () => {
    const reference = 0x40010000
    const monitors = await parseMonitoring(reference, [0x0000, 0x0001])

    expect(
      monitors.map(message => secondsAfter(reference, message.timestamp)),
    ).toEqual([0, 0, 1])
  })

  it('leaves a sample with the invalid timestamp16 without a timestamp', async () => {
    const reference = 0x4000FFF0
    const monitors = await parseMonitoring(reference, [0xFFFF, 0x0000])

    expect(
      monitors.map(message => secondsAfter(reference, message.timestamp)),
    ).toEqual([0, undefined, 16])
  })
})

describe('monitoring timestamp16 before the first full monitoring timestamp', () => {
  it('counts from the last full timestamp of another message', async () => {
    const reference = 0x4000FFF0
    const encoder = new FitEncoder()
    encoder.writeMessage(0, [
      { number: 0, size: 1, baseType: FitBaseType.Enum, value: 32 },
    ])
    // monitoring_info carries the only full timestamp so far
    encoder.writeMessage(
      103,
      [{ number: 253, size: 4, baseType: FitBaseType.Uint32, value: reference }],
      1,
    )
    for (const timestamp16 of [0xFFFA, 0x0000]) {
      encoder.writeMessage(
        55,
        [
          { number: 26, size: 2, baseType: FitBaseType.Uint16, value: timestamp16 },
          { number: 27, size: 1, baseType: FitBaseType.Uint8, value: 60 },
        ],
        2,
      )
    }
    // then monitoring's own full timestamp takes over
    encoder.writeMessage(
      55,
      [{ number: 253, size: 4, baseType: FitBaseType.Uint32, value: reference + 100 }],
      3,
    )
    encoder.writeMessage(
      55,
      [
        { number: 26, size: 2, baseType: FitBaseType.Uint16, value: 0x0060 },
        { number: 27, size: 1, baseType: FitBaseType.Uint8, value: 60 },
      ],
      2,
    )
    const parsed = await new FitParser({ force: false, strict: true }).parseAsync(
      encoder.close().buffer,
    )

    expect(
      (parsed.monitors ?? []).map(message => secondsAfter(reference, message.timestamp)),
    ).toEqual([10, 16, 100, 112])
  })

  it('still gives no timestamp when the file has no full timestamp at all', async () => {
    const encoder = new FitEncoder()
    encoder.writeMessage(
      55,
      [
        { number: 26, size: 2, baseType: FitBaseType.Uint16, value: 0x0010 },
        { number: 27, size: 1, baseType: FitBaseType.Uint8, value: 60 },
      ],
    )
    const parsed = await new FitParser({ force: false, strict: true }).parseAsync(
      encoder.close().buffer,
    )

    expect(parsed.monitors?.[0]?.timestamp).toBeUndefined()
  })
})
