import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import FitParser, { FitBaseType, FitEncoder, readFitMessages } from '../src/fit-parser.js'

const timestamp = FitEncoder.toFitTimestamp(new Date('2025-01-01T00:00:00Z'))

function courseFile() {
  const name = new Uint8Array(16)
  name.set(FitEncoder.string('Cycle course'))
  return new FitEncoder()
    .writeMessage(31, [
      { number: 4, size: 1, baseType: FitBaseType.Enum, value: 2 },
      { number: 5, size: name.length, baseType: FitBaseType.String, value: name },
    ])
    .writeMessage(20, [
      { number: 253, size: 4, baseType: FitBaseType.Uint32, value: timestamp },
      { number: 3, size: 1, baseType: FitBaseType.Uint8, value: 120 },
      { number: 5, size: 4, baseType: FitBaseType.Uint32, value: 100_000 },
      { number: 13, size: 1, baseType: FitBaseType.Sint8, value: 10 },
    ])
    .close()
}

const strictParser = new FitParser({ force: false, strict: true })

describe('editable FIT files', () => {
  it('keeps an independent byte-exact source for each parse and save', async () => {
    const source = courseFile()
    const withPadding = Buffer.concat([Buffer.of(1), source, Buffer.of(2)])
    const parser = new FitParser({ editable: true })
    const parsed = await parser.parseAsync(withPadding.subarray(1, -1))

    withPadding.fill(0)
    const saved = parser.save(parsed)
    expect(saved).toEqual(source)
    saved.fill(0)
    expect(parser.save(parsed)).toEqual(source)
  })

  it('saves edits in display units and preserves enum labels and UTF-8 text', async () => {
    const options = { lengthUnit: 'km', temperatureUnit: 'fahrenheit' }
    const parser = new FitParser({ ...options, editable: true, includeRawMessages: true })
    const input = courseFile()
    const parsed = await parser.parseAsync(input.buffer)
    parsed.course!.name = 'Café'
    parsed.course!.sport = 'running'
    const record = parsed.records![0]
    record.heart_rate = 135
    record.distance = 1.234564
    record.temperature = 68

    const saved = parser.save(parsed)
    expect(saved.length).toBe(input.length)
    expect(readFitMessages(saved).issues).toEqual([])
    const edited = await new FitParser({ ...options, force: false, strict: true }).parseAsync(saved.buffer)
    expect(edited.course).toMatchObject({ name: 'Café', sport: 'running' })
    expect(edited.records).toEqual([{
      timestamp: record.timestamp,
      heart_rate: 135,
      distance: expect.closeTo(1.23456, 10),
      temperature: 68,
    }])
    expect((await strictParser.parseAsync(input.buffer)).records?.[0]?.heart_rate).toBe(120)
  })

  it('rejects scaled values beyond the FIT range before rounding', async () => {
    const parser = new FitParser({ editable: true })
    const parsed = await parser.parseAsync(courseFile().buffer)
    const record = parsed.records![0]

    record.distance = -0.001
    expect(() => parser.save(parsed)).toThrow(/distance.*range/)
    record.distance = 42_949_672.941
    expect(() => parser.save(parsed)).toThrow(/distance.*range/)
    record.distance = 42_949_672.94
    expect((await strictParser.parseAsync(parser.save(parsed).buffer)).records?.[0]?.distance).toBe(record.distance)
  })

  it('preserves base units when an unknown unit matches an inherited property', async () => {
    const parser = new FitParser({ editable: true, lengthUnit: 'constructor' })
    const parsed = await parser.parseAsync(courseFile().buffer)
    expect(parsed.records![0].distance).toBe(1000)
    parsed.records![0].distance = 2000
    expect((await strictParser.parseAsync(parser.save(parsed).buffer)).records?.[0]?.distance).toBe(2000)
  })

  it('updates big-endian bytes in a compressed record and preserves unknown and developer bytes', async () => {
    const head = new FitEncoder()
      .writeMessage(65000, [{ number: 7, size: 1, baseType: FitBaseType.Byte, value: 0xAD }])
      .close()
    const time = new Uint8Array(4)
    new DataView(time.buffer).setUint32(0, timestamp, false)
    const definition = [0x60, 0, 1, 0, 20, 3]
    const nativeTime = [253, 4, FitBaseType.Uint32]
    const nativePower = [7, 2, FitBaseType.Uint16]
    const unknownField = [250, 1, FitBaseType.Byte]
    const developerField = [1, 3, 2, 4]
    const firstRecord = [0, ...time, 0x01, 0x2C, 0xA5, 0xDA, 0x7A]
    const compressedRecord = [0x80 | ((timestamp + 4) & 31), 0x01, 0x90, 0xC5, 0xDE, 0xAD]
    const data = [
      ...definition,
      ...nativeTime,
      ...nativePower,
      ...unknownField,
      ...developerField,
      ...firstRecord,
      ...compressedRecord,
    ]
    const input = new Uint8Array(head.length + data.length)
    input.set(head.subarray(0, -2))
    input.set(data, head.length - 2)
    const view = new DataView(input.buffer)
    view.setUint32(4, input.length - 16, true)
    view.setUint16(12, FitEncoder.calculateCRC(input.subarray(0, 12)), true)
    view.setUint16(input.length - 2, FitEncoder.calculateCRC(input.subarray(0, -2)), true)

    const parser = new FitParser({ editable: true })
    const parsed = await parser.parseAsync(input.buffer)
    const changed = parsed.records![1]
    changed.power = 700
    const saved = parser.save(parsed)

    const expected = input.slice()
    new DataView(expected.buffer).setUint16(expected.length - 7, 700, false)
    new DataView(expected.buffer).setUint16(expected.length - 2, FitEncoder.calculateCRC(expected.subarray(0, -2)), true)
    expect(saved).toEqual(expected)
    const output = await strictParser.parseAsync(saved.buffer)
    expect(output.records?.[1]).toEqual(changed)
    expect(output.records?.[1]?.timestamp?.getTime()).toBe(parsed.records![0].timestamp!.getTime() + 4000)
  })

  it('can save either activity view and rejects conflicting changes to aliases', async () => {
    const input = new FitEncoder()
      .writeMessage(34, [{ number: 0, size: 4, baseType: FitBaseType.Uint32, value: 2000 }])
      .close()
    const parser = new FitParser({ editable: true, mode: 'both' })
    const parsed = await parser.parseAsync(input.buffer as ArrayBuffer)
    parsed.activity.total_timer_time = 3
    expect((await strictParser.parseAsync(parser.save(parsed).buffer)).activity.total_timer_time).toBe(3)
    parsed.messages!.activity![0].total_timer_time = 4
    expect(() => parser.save(parsed)).toThrow('conflicts with')
  })

  it('rejects an edit that would change the interpretation of another field', async () => {
    const input = new FitEncoder()
      .writeMessage(23, [
        { number: 1, size: 1, baseType: FitBaseType.Uint8, value: 1 },
        { number: 25, size: 1, baseType: FitBaseType.Enum, value: 3 },
      ])
      .close()
    const parser = new FitParser({ editable: true })
    const parsed = await parser.parseAsync(input.buffer)
    expect(parsed.device_infos![0].device_type).toBe('heart_rate')
    parsed.device_infos![0].source_type = 'local'
    expect(() => parser.save(parsed)).toThrow(/decoded value unexpectedly.*device_type/)
  })

  it('rejects invalid edits atomically and allows a corrected edit', async () => {
    const parser = new FitParser({ editable: true })
    const input = courseFile()
    const parsed = await parser.parseAsync(input.buffer)
    const record = parsed.records![0]

    record.heart_rate = 255
    expect(() => parser.save(parsed)).toThrow(/heart_rate.*sentinel/)
    record.heart_rate = 126.5
    expect(() => parser.save(parsed)).toThrow(/heart_rate.*precision/)
    record.heart_rate = 135
    parsed.course!.name = 'é'.repeat(8)
    expect(() => parser.save(parsed)).toThrow(/name.*16 bytes/)
    parsed.course!.name = 'New course'
    expect((await strictParser.parseAsync(parser.save(parsed).buffer)).records?.[0]?.heart_rate).toBe(135)
  })

  it('rejects structural edits, timestamps, and saves without the matching parser', async () => {
    const parser = new FitParser({ editable: true })
    const input = courseFile()
    const parsed = await parser.parseAsync(input.buffer)
    expect(() => new FitParser({ editable: true }).save(parsed)).toThrow('from this parser')
    expect(() => parser.save({ ...parsed })).toThrow('from this parser')
    expect(() => new FitParser({ editable: true, rawMessagesOnly: true })).toThrow('requires decoded messages')

    parsed.records!.push({ heart_rate: 120 })
    expect(() => parser.save(parsed)).toThrow('added or removed')
    parsed.records!.pop()

    const original = parsed.records![0]
    parsed.records![0] = { ...original }
    expect(() => parser.save(parsed)).toThrow('in-place')
    parsed.records![0] = original

    original.timestamp!.setTime(0)
    expect(() => parser.save(parsed)).toThrow('timestamp edits are unsupported')
  })

  it('rejects CRC recovery in editable mode and saves concatenated inputs separately', async () => {
    const input = courseFile()
    const damaged = input.slice()
    damaged[damaged.length - 1] ^= 0xFF
    const parser = new FitParser({ editable: true, force: true, strict: false })

    await expect(parser.parseAsync(damaged.buffer)).rejects.toBe('File CRC mismatch')
    await expect(parser.parseAsync(Buffer.concat([input, input]))).rejects.toBe('Unexpected bytes after FIT file')
    const [first, second] = await parser.parseFilesAsync(Buffer.concat([input, input]))
    first.records![0].heart_rate = 135
    expect((await strictParser.parseAsync(parser.save(first).buffer)).records?.[0]?.heart_rate).toBe(135)
    expect(parser.save(second)).toEqual(input)
  })
})
