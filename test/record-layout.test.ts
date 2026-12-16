import type { MessageTypeDefinition } from '../src/binary.js'
import { Buffer } from 'node:buffer'
import { assert, describe, expect, it } from 'vitest'
import { readRecord } from '../src/binary.js'
import FitParser, { FitEncoder, FitBaseType as T } from '../src/fit-parser.js'
import { FIT } from '../src/fit.js'

function file(...sections: number[][]): ArrayBuffer {
  const packets = sections.flat()
  const bytes = new Uint8Array(12 + packets.length + 2)
  bytes.set([12, 0x20, 1, 0])
  bytes.set([0x2E, 0x46, 0x49, 0x54], 8)
  const view = new DataView(bytes.buffer)
  view.setUint32(4, packets.length, true)
  bytes.set(packets, 12)
  view.setUint16(bytes.length - 2, FitEncoder.calculateCRC(bytes.subarray(0, -2)), true)
  return bytes.buffer
}

describe('repeated activity record layouts', () => {
  it('skips the general decoder scratch array until options require it', () => {
    const bytes = Uint8Array.of(0x40, 0, 0, 20, 0, 1, 6, 2, T.Uint16, 0, 0xB8, 0x0B)
    const definitions: MessageTypeDefinition[] = []
    const options = { force: true, speedUnit: 'm/s', lengthUnit: 'm', temperatureUnit: 'celsius', pressureUnit: 'bar' }
    const { nextIndex } = readRecord(bytes, definitions, [], 0, options, undefined, 0)
    const initial = definitions[0].rawData?.slice()
    const decode = () => readRecord(bytes, definitions, [], nextIndex, options, undefined, 0)

    expect(decode().message).toEqual({ speed: 3 })
    expect(definitions[0].rawData).toEqual(initial)
    options.speedUnit = 'km/h'
    expect(decode().message.speed).toBeCloseTo(10.8)
    expect(definitions[0].rawData).toEqual([3000])
    const rawOptions = { ...options, speedUnit: 'm/s', includeRawMessages: true }
    const raw = readRecord(bytes, definitions, [], nextIndex, rawOptions, undefined, 0)
    expect(raw.rawFields).toEqual([{ fieldDefinitionNumber: 6, baseType: T.Uint16, rawValue: [0xB8, 0x0B] }])
  })

  it('matches validated decoding for every field in the current record profile', async () => {
    const types = new Map(Object.entries(FIT.types.fit_base_type).map(([id, name]) => [name, Number(id)]))
    const parser = new FitParser()
    const validated = new FitParser({ force: false })
    // Separate definitions keep arrays and other fallback fields from disabling scalar layouts.
    for (const id of Object.keys(FIT.messages[20]).map(Number).filter(Number.isInteger)) {
      const field = FIT.messages[20][id]
      const type = field.baseType ?? field.type
      const base = types.get(type)
      assert.isDefined(base, field.field)
      const width = Number(type.match(/\d+/)?.[0] ?? 8) / 8
      const size = field.array ? 2 * width : width
      const input = file(
        [0x40, 0, 0, 20, 0, 1, id, size, base],
        [0, ...new Uint8Array(size).fill(1)],
        [0, ...new Uint8Array(size).fill(0xFF)],
      )
      const result = await parser.parseAsync(input)
      expect(result.records?.[0]).toHaveProperty(field.field)
      expect(result, field.field).toStrictEqual(await validated.parseAsync(input))
    }
  })

  it.each([true, false])('matches validated decoding for mixed scalars with littleEndian=%s', async (littleEndian) => {
    const data = new Uint8Array(19)
    const view = new DataView(data.buffer)
    view.setInt32(0, -536870912, littleEndian)
    view.setUint16(4, 2750, littleEndian)
    view.setUint32(6, 12345, littleEndian)
    view.setFloat32(10, -1.5, littleEndian)
    data.set([0x80 | 42, 1, 0xFF, 0xEE, 0xF9], 14)
    const input = file(
      [0x40, 0, littleEndian ? 0 : 1, ...(littleEndian ? [20, 0] : [0, 20]), 8],
      [0, 4, T.Sint32, 2, 2, T.Uint16, 5, 4, T.Uint32, 114, 4, T.Float32],
      [30, 1, T.Uint8, 42, 1, T.Enum, 240, 2, T.Uint16, 13, 1, T.Sint8],
      [0, ...data],
      [0, ...new Uint8Array(19).fill(0xFF)],
      [0, ...new Uint8Array(19)],
    )
    const padded = Buffer.concat([Buffer.alloc(7), Buffer.from(input), Buffer.alloc(3)])
    const result = await new FitParser().parseAsync(padded.subarray(7, -3))
    expect(result).toStrictEqual(await new FitParser({ force: false }).parseAsync(input))
    expect(result.records?.[0]).toMatchObject({
      position_lat: -45,
      altitude: 50,
      distance: 123.45,
      grit: -1.5,
      left_right_balance: { right: true, value: 42 },
      temperature: -7,
    })
    expect(result.records?.[1]).not.toHaveProperty('grit')
    expect(result.records?.[1]).not.toHaveProperty('distance')
    expect(result.records?.[2]).toMatchObject({ grit: 0, distance: 0, temperature: 0 })
  })

  it('updates and clears the reference used by compressed timestamps', async () => {
    const input = file(
      [0x40, 0, 0, 20, 0, 2, 253, 4, T.Uint32, 3, 1, T.Uint8],
      [0, 31, 0, 0, 0, 120],
      [0x81, 121],
      [0, 255, 255, 255, 255, 122],
      [0x82, 123],
      [0, 66, 0, 0, 0, 124],
      [0x83, 125],
    )
    const { records } = await new FitParser({ mode: 'both' }).parseAsync(input)
    expect(records?.map(record => record.timestamp?.getTime())).toEqual([
      631065631000,
      631065633000,
      undefined,
      undefined,
      631065666000,
      631065667000,
    ])
    expect(records?.map(record => record.heart_rate)).toEqual([120, 121, 122, 123, 124, 125])
  })

  it('replaces a local layout across developer and native definitions and resets between files', async () => {
    const first = file(
      [0x40, 0, 0, 20, 0, 1, 3, 1, T.Uint8, 0, 120],
      [0x60, 0, 0, 20, 0, 1, 4, 1, T.Uint8, 1, 1, 2, 0, 0, 70, 5, 6],
      [0x40, 0, 1, 0, 20, 1, 7, 2, T.Uint16, 0, 1, 2],
    )
    const second = file([0x40, 0, 0, 20, 0, 1, 6, 2, T.Uint16, 0, 0xB8, 0x0B])
    const parser = new FitParser()
    const files = await parser.parseFilesAsync(Buffer.concat([Buffer.from(first), Buffer.from(second)]))
    expect(files[0].records).toEqual([{ heart_rate: 120 }, { cadence: 70 }, { power: 258 }])
    expect(files[1].records).toEqual([{ speed: 3 }])
    const custom = await new FitParser({ speedUnit: 'km/h' }).parseAsync(second)
    expect(custom.records?.[0].speed).toBeCloseTo(10.8)
    const raw = await new FitParser({ includeUnmappedMessages: true }).parseAsync(first)
    expect(raw.unmapped_messages?.[0]).toMatchObject({
      message_index: 1,
      developer_fields: [{ raw_value: [5, 6] }],
    })
  })

  it('retains per-field recovery for an incomplete final record', async () => {
    const input = file(
      [0x40, 0, 0, 20, 0, 2, 3, 1, T.Uint8, 5, 4, T.Uint32],
      [0, 120, 100, 0, 0, 0],
      [0, 121],
    )
    const { records } = await new FitParser().parseAsync(input)
    expect(records).toEqual([{ heart_rate: 120, distance: 1 }, { heart_rate: 121 }])
    await expect(new FitParser({ strict: true }).parseAsync(input)).rejects.toThrow('Invalid FIT data record bounds')
  })
})
