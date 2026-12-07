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

const earlyMonitoringReference = 0x4000FFF0

async function parseEarlyMonitoring(
  samples: number[],
  options: { monitoringInfo?: boolean, deviceInfo?: boolean, closingOffset?: number },
) {
  const encoder = new FitEncoder()
  encoder.writeMessage(0, [
    { number: 0, size: 1, baseType: FitBaseType.Enum, value: 32 },
  ])
  if (options.monitoringInfo) {
    encoder.writeMessage(
      103,
      [{ number: 253, size: 4, baseType: FitBaseType.Uint32, value: earlyMonitoringReference }],
      1,
    )
  }
  if (options.deviceInfo) {
    // This later device metadata timestamp is unrelated to the sample clock.
    encoder.writeMessage(
      23,
      [{ number: 253, size: 4, baseType: FitBaseType.Uint32, value: earlyMonitoringReference + 60 }],
      4,
    )
  }
  const writeSample = (timestamp16: number) => encoder.writeMessage(
    55,
    [
      { number: 26, size: 2, baseType: FitBaseType.Uint16, value: timestamp16 },
      { number: 27, size: 1, baseType: FitBaseType.Uint8, value: 60 },
    ],
    2,
  )
  samples.forEach(writeSample)
  if (options.closingOffset !== undefined) {
    const fullTimestamp = earlyMonitoringReference + options.closingOffset
    encoder.writeMessage(
      55,
      [{ number: 253, size: 4, baseType: FitBaseType.Uint32, value: fullTimestamp }],
      3,
    )
    writeSample((fullTimestamp + 12) & 0xFFFF)
  }
  const parsed = await new FitParser({ force: false, strict: true }).parseAsync(
    encoder.close().buffer,
  )
  return (parsed.monitors ?? []).map(
    message => secondsAfter(earlyMonitoringReference, message.timestamp),
  )
}

describe('monitoring timestamp16 before the first full monitoring timestamp', () => {
  it('uses the monitoring window across rollover despite an intervening device timestamp', async () => {
    expect(await parseEarlyMonitoring([0xFFFA, 0x0000], {
      monitoringInfo: true,
      deviceInfo: true,
      closingOffset: 100,
    })).toEqual([10, 16, 100, 112])
  })

  it('allows an early sample to share the closing full timestamp', async () => {
    expect(await parseEarlyMonitoring([0xFFFA], {
      monitoringInfo: true,
      closingOffset: 10,
    })).toEqual([10, 10, 22])
  })

  it('leaves early samples untimed when there is no preceding monitoring_info timestamp', async () => {
    expect(await parseEarlyMonitoring([0xFFFA], {
      deviceInfo: true,
      closingOffset: 100,
    })).toEqual([undefined, 100, 112])
  })

  it('leaves early samples untimed when there is no later full monitoring timestamp', async () => {
    expect(await parseEarlyMonitoring([0xFFFA], {
      monitoringInfo: true,
    })).toEqual([undefined])
  })

  it('leaves a sample untimed when the file has no full timestamp at all', async () => {
    expect(await parseEarlyMonitoring([0x0010], {})).toEqual([undefined])
  })

  it.each([
    { samples: [0xFFFA, 0x0000], closingOffset: 12 },
    { samples: [0x0000, 0xFFFA], closingOffset: 100 },
    { samples: [0xFFFA, 0x0000], closingOffset: 65536 },
  ])('leaves the early samples untimed with inconsistent or ambiguous timing $samples / $closingOffset', async ({
    samples,
    closingOffset,
  }) => {
    expect(await parseEarlyMonitoring(samples, {
      monitoringInfo: true,
      closingOffset,
    })).toEqual([undefined, undefined, closingOffset, closingOffset + 12])
  })
})
