import type { FitParserOptions } from './fit-parser.js'
import type {
  FieldDefinition,
  MessageName,
} from './fit.js'
import type { FitOptions, Unit } from './fit_types.js'
import { Buffer } from 'buffer'
import { FitEncoder } from './fit-encoder.js'
import { FIT } from './fit.js'
import { getFitMessage, getFitMessageBaseType } from './messages.js'
import { getFitBaseTypeId } from './raw-message-reader.js'

const CompressedLocalMsgNumMask = 0x60 as const
const CompressedHeaderMask = 0x80 as const
const CompressedTimestampMask = 0x1F as const
const MonitoringTimestampMask = 0xFFFF as const
const MonitoringTimestampPeriod = MonitoringTimestampMask + 1
const GarminTimeOffset = 631065600000 as const

interface FormatTypeMetadata {
  entries: [string, string | number][]
  hasMask: boolean
  typeMap: Record<string, string | number>
}

export interface MessageTypeDefinition {
  littleEndian: boolean
  globalMessageNumber: number
  numberOfFields: number
  fieldDefs: FieldDefinition[]
  developerFieldDefs?: DeveloperFieldDefinition[]
  rawData?: any[]
  completeDefinition?: boolean
  reservedHeaderBit?: boolean
}

export interface DeveloperFieldDefinition {
  developerDataIndex: number
  fieldDefinitionNumber: number
  size: number
  resolvedFieldDef?: FieldDefinition
  resolvedFrom?: unknown
}

type EarlyMonitoringTime = number | {
  reference: number
  seconds: number
  sample: { timestamp?: Date }
}

export interface DecoderState {
  lastTimestamp?: number
  monitoringTimestamp?: number
  monitoringInfoTimestamp?: number
  earlyMonitoringTimes?: EarlyMonitoringTime[]
}

export interface RawDeveloperFieldValue {
  developerDataIndex: number
  fieldDefinitionNumber: number
  rawValue: number[]
}

export interface RawFieldValue {
  fieldDefinitionNumber: number
  baseType: number
  rawValue: number[]
}

export interface EditableField {
  definition: FieldDefinition
  byteOffset: number
}

export type EditableFields = Map<string, EditableField | undefined>

const InvalidFieldData = Symbol('invalid FIT field data')
const formatTypeMetadata = new Map<string | number, FormatTypeMetadata>()
const uint8CompatibleTypes = new Set(['enum', 'uint8', 'byte'])

function retainsRawMessages(options: FitParserOptions): boolean {
  return options.includeRawMessages === true
    || Array.isArray(options.includeRawMessages)
}

function retainsRawMessage(options: FitParserOptions, globalMessageNumber: number): boolean {
  return options.includeRawMessages === true
    || (Array.isArray(options.includeRawMessages)
      && options.includeRawMessages.includes(globalMessageNumber))
}

function getFitBaseType(baseType: number): string | number | undefined {
  // Some producers omit the endian flag. The definition's architecture still
  // determines byte order; retain the original type byte for raw consumers.
  return FIT.types.fit_base_type[baseType]
    ?? (getFitBaseTypeId(baseType) === null ? undefined : FIT.types.fit_base_type[baseType | 0x80])
}

function baseTypeSize(type: string | number | undefined): number | undefined {
  switch (type) {
    case 'enum':
    case 'sint8':
    case 'uint8':
    case 'uint8z':
    case 'byte':
      return 1
    case 'sint16':
    case 'uint16':
    case 'uint16z':
      return 2
    case 'sint32':
    case 'uint32':
    case 'uint32z':
    case 'float32':
      return 4
    case 'float64':
      return 8
    default:
      return undefined
  }
}

function requiresBoundedEndianDataView(type: string | number | undefined, size: number): boolean {
  const elementSize = baseTypeSize(type)
  return elementSize !== undefined && size % elementSize !== 0
}

function areProfileBaseTypesCompatible(
  profileType: string | number | undefined,
  wireType: string | number | undefined,
): boolean {
  if (profileType === undefined || profileType === wireType) {
    return true
  }

  // FIT producers commonly interchange enum, uint8, and byte definitions.
  // They have the same width and value representation; keeping the semantic
  // profile type is safe while still rejecting width and sign conflicts.
  return uint8CompatibleTypes.has(String(profileType))
    && uint8CompatibleTypes.has(String(wireType))
}

export function addEndian(littleEndian: boolean, bytes: number[]): number {
  let result = 0
  if (!littleEndian)
    bytes.reverse()
  for (let i = 0; i < bytes.length; i++) {
    result += (bytes[i] << (i << 3)) >>> 0
  }

  return result
}

function readData(
  blob: Uint8Array,
  dataView: DataView,
  fDef: FieldDefinition,
  startIndex: number,
): any {
  const rawType
    = fDef.rawType ?? getFitBaseType(fDef.baseTypeNo) ?? fDef.type
  if (rawType === 'string') {
    // Profile strings end at the first null: devices may leave other bytes
    // after it, e.g. Garmin in workout step notes. Developer strings keep
    // every non-null byte, as before.
    const temp: number[] = []
    for (let i = 0; i < fDef.size; i++) {
      const byte = blob[startIndex + i]
      if (byte) {
        temp.push(byte)
      }
      else if (fDef.isDeveloperField !== true) {
        break
      }
    }
    return Buffer.from(temp).toString('utf-8')
  }

  const elementSize = baseTypeSize(rawType)
  if (elementSize === undefined) {
    return InvalidFieldData
  }

  if (
    fDef.size < elementSize
    || fDef.size % elementSize !== 0
    || startIndex < 0
    || startIndex + fDef.size > blob.length
    || startIndex + fDef.size > dataView.byteLength
  ) {
    return InvalidFieldData
  }

  const isArray = fDef.array === true
    || String(fDef.type).endsWith('_array')
    || fDef.type === 'exercise_category_array'
    || (fDef.isDeveloperField === true && fDef.size > elementSize)
  if (!isArray) {
    return readScalar(dataView, startIndex, rawType, fDef.littleEndian)
  }
  const values: number[] = []
  for (let offset = 0; offset < fDef.size; offset += elementSize) {
    values.push(readScalar(dataView, startIndex + offset, rawType, fDef.littleEndian))
  }
  return values
}

function readScalar(view: DataView, offset: number, type: string | number, littleEndian: boolean): number {
  switch (type) {
    case 'sint8':
      return view.getInt8(offset)
    case 'sint16':
      return view.getInt16(offset, littleEndian)
    case 'uint16':
    case 'uint16z':
      return view.getUint16(offset, littleEndian)
    case 'sint32':
      return view.getInt32(offset, littleEndian)
    case 'uint32':
    case 'uint32z':
      return view.getUint32(offset, littleEndian)
    case 'float32':
      return view.getFloat32(offset, littleEndian)
    case 'float64':
      return view.getFloat64(offset, littleEndian)
    default:
      return view.getUint8(offset)
  }
}

function timestampDate(seconds: number): Date {
  return new Date(seconds * 1000 + GarminTimeOffset)
}

function coordinateDegrees(semicircles: number): number {
  return semicircles * FIT.scConst
}

function scaledValue(value: number, scale?: number | null, offset?: number): number {
  return scale ? value / scale + (offset ?? 0) : value
}

function formatByType(
  data: any,
  type: string | number,
  scale: number | null,
  offset: number,
  units?: string,
): any {
  switch (type) {
    case 'date_time':
    case 'local_date_time':
      return timestampDate(data)
    case 'sint32':
      return units === 'semicircles'
        ? coordinateDegrees(data)
        : scaledValue(data, scale, offset)
    case 'sint8':
    case 'uint8':
    case 'uint8z':
    case 'sint16':
    case 'uint16':
    case 'uint16z':
    case 'uint32':
    case 'uint32z':
    case 'float32':
    case 'float64':
      return scaledValue(data, scale, offset)
    case 'uint32_array':
    case 'uint16_array':
    case 'uint8_array':
      if (Array.isArray(data)) {
        const baseType = type.replace('_array', '')
        return data.map((dataItem: number) => {
          if (isInvalidValue(dataItem, baseType)) {
            return null
          }
          return scaledValue(dataItem, scale, offset)
        })
      }
      return scaledValue(data, scale, offset)
    case 'exercise_category_array':
      if (Array.isArray(data)) {
        return data.map((dataItem: number) => {
          if (isInvalidValue(dataItem, 'uint16')) {
            return null
          }
          return formatByType(dataItem, 'exercise_category', scale, offset)
        })
      }
      return formatByType(data, 'exercise_category', scale, offset)
    default:
    {
      const typeMap = FIT.types[type] as Record<string, string | number> | undefined
      if (!typeMap) {
        return data
      }

      let metadata = formatTypeMetadata.get(type)
      if (!metadata) {
        const entries: [string, string | number][] = []
        let hasMask = false
        for (const key in typeMap) {
          if (key in typeMap) {
            const value = typeMap[key]
            entries.push([key, value])
            if (String(value) === 'mask') {
              hasMask = true
            }
          }
        }
        metadata = { entries, hasMask, typeMap }
        formatTypeMetadata.set(type, metadata)
      }

      if (!metadata.hasMask) {
        const mapped = metadata.typeMap[String(data)]
        return mapped === undefined ? data : mapped
      }

      const dataItem: any = {}
      for (const [key, value] of metadata.entries) {
        if (value === 'mask') {
          dataItem.value = data & Number(key)
        }
        else {
          dataItem[value] = (data & Number(key)) !== 0
        }
      }
      return dataItem
    }
  }
}

function invalidValueForType(type: string | number): number | undefined {
  switch (type) {
    case 'enum':
      return 0xFF
    case 'sint8':
      return 0x7F
    case 'uint8':
      return 0xFF
    case 'sint16':
      return 0x7FFF
    case 'uint16':
      return 0xFFFF
    case 'sint32':
      return 0x7FFFFFFF
    case 'uint32':
      return 0xFFFFFFFF
    case 'string':
      return 0x00
    case 'float32':
      return Number.NaN
    case 'float64':
      return Number.NaN
    case 'uint8z':
      return 0x00
    case 'uint16z':
      return 0x0000
    case 'uint32z':
      return 0x000000
    case 'byte':
      return 0xFF
    case 'sint64':
      // eslint-disable-next-line no-loss-of-precision
      return 0x7FFFFFFFFFFFFFFF
    case 'uint64':
      // eslint-disable-next-line no-loss-of-precision
      return 0xFFFFFFFFFFFFFFFF
    case 'uint64z':
      return 0x0000000000000000
    default:
      return undefined
  }
}

function isInvalidValue(data: any, type: string | number): boolean {
  const invalid = invalidValueForType(type)
  return invalid !== undefined && (Number.isNaN(invalid) ? Number.isNaN(data) : data === invalid)
}

function isInvalidBaseTypeValue(data: any, baseTypeNo: number): boolean {
  if (Array.isArray(data)) {
    return false
  }

  const baseType = getFitBaseType(baseTypeNo)
  return typeof baseType === 'string' ? isInvalidValue(data, baseType) : false
}

function formatFieldValue(
  data: any,
  fDef: FieldDefinition,
  options: FitParserOptions,
  fields: any,
): any {
  const field = fDef.name
  const scale = fDef.scale ?? null
  const offset = fDef.offset ?? 0

  if (
    Array.isArray(data)
    && !String(fDef.type).endsWith('_array')
    && fDef.type !== 'exercise_category_array'
  ) {
    const rawType = fDef.rawType ?? getFitBaseType(fDef.baseTypeNo) ?? fDef.type
    return data.map((item) => {
      if (isInvalidValue(item, rawType)) {
        return null
      }
      return applyOptions(
        formatByType(item, fDef.type, scale, offset, fDef.units),
        field,
        options,
        fields,
      )
    })
  }

  return applyOptions(
    formatByType(data, fDef.type, scale, offset, fDef.units),
    field,
    options,
    fields,
  )
}

function isOutputFieldName(field: string | undefined): field is string {
  return field !== 'unknown' && field !== '' && field !== undefined
}

function lookupUnit(
  unitsList: keyof FitOptions,
  unitName?: string,
): Unit<string>[string] | undefined {
  const units = FIT.options[unitsList] as Unit<string>
  return unitName && Object.prototype.hasOwnProperty.call(units, unitName)
    ? units[unitName]
    : undefined
}

function displayUnit(field: string, options: FitParserOptions): Unit<string>[string] | undefined {
  switch (field) {
    case 'speed':
    case 'enhanced_speed':
    case 'vertical_speed':
    case 'avg_speed':
    case 'avg_grade_adjusted_speed':
    case 'max_speed':
    case 'speed1s':
    case 'ball_speed':
    case 'enhanced_avg_speed':
    case 'enhanced_max_speed':
    case 'avg_pos_vertical_speed':
    case 'max_pos_vertical_speed':
    case 'avg_neg_vertical_speed':
    case 'max_neg_vertical_speed':
      return lookupUnit('speedUnits', options.speedUnit)
    case 'distance':
    case 'total_distance':
    case 'enhanced_avg_altitude':
    case 'enhanced_min_altitude':
    case 'enhanced_max_altitude':
    case 'enhanced_altitude':
    case 'height':
    case 'odometer':
    case 'avg_stroke_distance':
    case 'min_altitude':
    case 'avg_altitude':
    case 'max_altitude':
    case 'total_ascent':
    case 'total_descent':
    case 'altitude':
    case 'cycle_length':
    case 'auto_wheelsize':
    case 'custom_wheelsize':
    case 'gps_accuracy':
      return lookupUnit('lengthUnits', options.lengthUnit)
    case 'temperature':
    case 'min_temperature':
    case 'temperature_min':
    case 'avg_temperature':
    case 'max_temperature':
    case 'temperature_max':
      return lookupUnit('temperatureUnits', options.temperatureUnit)
    case 'pressure':
    case 'start_pressure':
    case 'end_pressure':
      return lookupUnit('pressureUnits', options.pressureUnit)
  }
}

function applyOptions(data: any, field: string, options: FitParserOptions, fields: any): any {
  switch (field) {
    case 'device_type': {
      const isLocal = fields.source_type === 'local' || fields.source_type === 5
      const isBLE = fields.source_type === 'bluetooth_low_energy' || fields.source_type === 3 || fields.source_type === 'bluetooth' || fields.source_type === 2
      const isANT = fields.source_type === 'antplus' || fields.source_type === 1 || fields.source_type === 'ant' || fields.source_type === 0

      if (isLocal) {
        return FIT.types.local_device_type[data] || data
      }
      if (isBLE) {
        return FIT.types.ble_device_type[data] || data
      }
      if (isANT) {
        return FIT.types.antplus_device_type[data] || data
      }
      return data
    }
    case 'ant_id': {
      const n1 = (data >>> 28) & 0xF
      const n2 = (data >>> 24) & 0xF
      const n3 = (data >>> 16) & 0xFF
      const n4 = data & 0xFFFF
      return `${n1.toString(16).toUpperCase()}-${n2.toString(16).toUpperCase()}-${n3.toString(16).toUpperCase().padStart(2, '0')}-${n4.toString(16).toUpperCase().padStart(4, '0')}`
    }
    default: {
      const unit = displayUnit(field, options)
      return unit ? data * unit.multiplier + unit.offset : data
    }
  }
}

/** Patches a native scalar and returns the value at the field's wire precision. */
export function writeEditedField(
  bytes: Uint8Array,
  view: DataView,
  { definition, byteOffset }: EditableField,
  value: unknown,
  options: FitParserOptions,
): number | string {
  const { name, rawType, type, size, littleEndian } = definition
  if (
    definition.array || definition.fDefNo === 253
    || type === 'date_time' || type === 'local_date_time'
    || name.includes('timestamp')
    || name === 'device_type' || name === 'ant_id'
  ) {
    throw new TypeError('Field has no supported scalar edit')
  }

  if (rawType === 'string') {
    if (typeof value !== 'string' || value.includes('\0')) {
      throw new TypeError('Expected a string without NUL characters')
    }
    const encoded = FitEncoder.string(value)
    if (encoded.length > size) {
      throw new RangeError(`String including its terminator must fit in ${size} bytes`)
    }
    bytes.fill(0, byteOffset, byteOffset + size)
    bytes.set(encoded, byteOffset)
    if (readData(bytes, view, definition, byteOffset) !== value) {
      throw new RangeError('String must be valid UTF-8')
    }
    return value
  }

  const width = baseTypeSize(rawType)
  if (typeof rawType !== 'string' || width !== size) {
    throw new TypeError('Field has no supported scalar wire type')
  }

  const unit = displayUnit(name, options)
  const coordinate = type === 'sint32' && definition.units === 'semicircles'
  const scale = baseTypeSize(type) && type !== 'enum' && type !== 'byte'
    ? definition.scale
    : undefined
  const labels = FIT.types[type]
  let raw: number
  if (typeof value === 'string' && labels) {
    const matches = Object.keys(labels).filter(key => labels[Number(key)] === value)
    if (matches.length !== 1) {
      throw new RangeError('Expected an unambiguous FIT enum label')
    }
    raw = Number(matches[0])
  }
  else if (typeof value === 'number' && Number.isFinite(value)) {
    const base = unit ? (value - unit.offset) / unit.multiplier : value
    raw = coordinate
      ? base / FIT.scConst
      : scale ? (base - (definition.offset ?? 0)) * scale : base
  }
  else {
    throw new TypeError('Expected a finite number or a FIT enum label')
  }

  if (rawType === 'float32') {
    view.setFloat32(byteOffset, raw, littleEndian)
  }
  else if (rawType === 'float64') {
    view.setFloat64(byteOffset, raw, littleEndian)
  }
  else {
    const signed = rawType.startsWith('sint')
    const limit = 2 ** (width * 8 - (signed ? 1 : 0))
    const minimum = signed ? -limit : 0
    const maximum = limit - 1
    const converted = coordinate || (scale && (scale !== 1 || definition.offset))
      || (unit && (unit.multiplier !== 1 || unit.offset !== 0))
    if (converted) {
      const sentinel = invalidValueForType(rawType)
      const firstValue = sentinel === minimum ? minimum + 1 : minimum
      const lastValue = sentinel === maximum ? maximum - 1 : maximum
      const boundary = raw < firstValue ? firstValue : raw > lastValue ? lastValue : undefined
      if (boundary !== undefined) {
        // Compare in display units at the boundary, where inverting the
        // parser's conversion can introduce floating-point error.
        if (value !== formatFieldValue(boundary, definition, options, {})) {
          throw new RangeError('Value is outside the FIT integer range')
        }
        raw = boundary
      }
      raw = Math.round(raw)
    }
    if (!Number.isInteger(raw) || raw < minimum || raw > maximum) {
      throw new RangeError('Value is outside the FIT integer range or precision')
    }
    if (width === 1) {
      view.setUint8(byteOffset, raw)
    }
    else if (width === 2) {
      view.setUint16(byteOffset, raw, littleEndian)
    }
    else {
      view.setUint32(byteOffset, raw, littleEndian)
    }
  }

  const written = readData(bytes, view, definition, byteOffset)
  if (!Number.isFinite(written) || isInvalidValue(written, type) || isInvalidValue(written, rawType)) {
    throw new RangeError('Value overflows the FIT field or encodes its missing-value sentinel')
  }

  const decoded = formatFieldValue(written, definition, options, {})
  if (
    typeof decoded !== typeof value
    || (labels && decoded !== value)
    || (typeof decoded === 'number' && !Number.isFinite(decoded))
  ) {
    throw new RangeError('Value cannot be represented as the requested FIT field')
  }
  return decoded
}

function resolveDeveloperFieldDefinition(
  developerFieldDef: DeveloperFieldDefinition,
  littleEndian: boolean,
  developerFields: any[],
  options: FitParserOptions,
): FieldDefinition | undefined {
  const description
    = developerFields[developerFieldDef.developerDataIndex]?.[
      developerFieldDef.fieldDefinitionNumber
    ]

  if (!description) {
    developerFieldDef.resolvedFieldDef = undefined
    developerFieldDef.resolvedFrom = undefined
    return undefined
  }

  if (
    developerFieldDef.resolvedFrom === description
    && developerFieldDef.resolvedFieldDef
  ) {
    return developerFieldDef.resolvedFieldDef
  }

  const describedBaseType = description.fit_base_type_id
  const baseType = typeof describedBaseType === 'number'
    ? describedBaseType
    : Number(Object.entries(FIT.types.fit_base_type).find(
        ([, typeName]) => typeName === describedBaseType,
      )?.[0])
  const type = getFitBaseType(baseType)
  if (!Number.isInteger(baseType) || type === undefined) {
    developerFieldDef.resolvedFieldDef = undefined
    developerFieldDef.resolvedFrom = undefined
    if (options.force || retainsRawMessages(options)) {
      return undefined
    }
    throw new Error(
      `Unsupported base type for developer data index ${developerFieldDef.developerDataIndex}, field ${developerFieldDef.fieldDefinitionNumber}`,
    )
  }

  const resolvedFieldDef: FieldDefinition = {
    type,
    rawType: type,
    fDefNo: developerFieldDef.fieldDefinitionNumber,
    size: developerFieldDef.size,
    array: type !== 'string'
      && developerFieldDef.size > (baseTypeSize(type) ?? developerFieldDef.size),
    endianAbility: (baseType & 128) === 128,
    littleEndian,
    baseTypeNo: baseType,
    name: description.field_name ?? '',
    dataType: getFitMessageBaseType(baseType & 15),
    scale: description.scale ?? 1,
    // FIT developer-field descriptions use `raw / scale - offset`. This
    // parser's formatter retains the legacy equivalent signed offset and adds
    // it after scaling.
    offset: -(description.offset ?? 0),
    units: description.units ?? '',
    requiresBoundedDataView: requiresBoundedEndianDataView(
      type,
      developerFieldDef.size,
    ),
    developerDataIndex: developerFieldDef.developerDataIndex,
    isDeveloperField: true,
  }

  developerFieldDef.resolvedFieldDef = resolvedFieldDef
  developerFieldDef.resolvedFrom = description
  return resolvedFieldDef
}

function recordError(message: string, byteOffset: number, recordHeader?: number): Error {
  return Object.assign(new Error(message), {
    byteOffset,
    ...(recordHeader === undefined ? {} : { recordHeader }),
  })
}

function advanceMonitoringTimestamp(reference: number, timestamp16: number): number {
  return reference + ((timestamp16 - (reference & MonitoringTimestampMask)) & MonitoringTimestampMask)
}

function recoverEarlyMonitoringTimestamps(times: EarlyMonitoringTime[], upperBound: number): void {
  let previous = -Infinity
  for (const time of times) {
    const seconds = typeof time === 'number' ? time : time.seconds
    if (
      seconds < previous
      || seconds > upperBound
      || (typeof time !== 'number' && upperBound - time.reference >= MonitoringTimestampPeriod)
    ) {
      return
    }
    previous = seconds
  }

  for (const time of times) {
    if (typeof time !== 'number') {
      time.sample.timestamp = new Date(time.seconds * 1000 + GarminTimeOffset)
    }
  }
}

interface RecordField {
  definition: FieldDefinition
  offset: number
  rawType: string | number
  invalid: number
  format: 'number' | 'coordinate' | 'timestamp' | 'profile'
}

interface RecordLayout {
  size: number
  fields: RecordField[]
}

interface LocalDefinition extends MessageTypeDefinition {
  recordLayout?: RecordLayout
}

// readRecord accepts options per call. Check their values again on use, even
// when the caller reuses the same object between definition and data records.
function supportsRecordLayout(options: FitParserOptions): boolean {
  return !!options.force && !options.strict && !options.elapsedRecordField
    && !options.includeRawMessages && !options.rawMessagesOnly
    && !options.includeRawDeveloperFields && !options.includeUnmappedMessages
    && options.speedUnit === 'm/s' && options.lengthUnit === 'm'
    && options.temperatureUnit === 'celsius' && options.pressureUnit === 'bar'
}

// Ordinary activity samples repeat the same layout thousands of times. Prepare
// it on the local definition so replacing that definition also drops the layout.
function prepareRecordLayout(message: MessageTypeDefinition, options: FitParserOptions): RecordLayout | undefined {
  if (
    message.globalMessageNumber !== 20 || !message.completeDefinition
    || message.reservedHeaderBit || message.developerFieldDefs?.length
    || !supportsRecordLayout(options)
  ) {
    return undefined
  }

  const fields: RecordField[] = []
  let size = 0
  for (const definition of message.fieldDefs) {
    const { rawType, type, fDefNo, name } = definition
    if (rawType === undefined || definition.array || definition.size !== baseTypeSize(rawType)) {
      return undefined
    }
    const offset = size
    size += definition.size
    if (fDefNo === 253 && (type !== 'date_time' || rawType !== 'uint32')) {
      return undefined
    }
    if (!isOutputFieldName(name)) {
      continue
    }
    const invalid = invalidValueForType(rawType)
    const semanticInvalid = invalidValueForType(type)
    // Keep mismatched wire types (including unsigned temperature recovery)
    // and fields depending on other raw values on the general decoder.
    if (invalid === undefined || (semanticInvalid !== undefined && !Object.is(semanticInvalid, invalid))
      || name === 'device_type' || name === 'ant_id') {
      return undefined
    }
    let format: RecordField['format'] = 'profile'
    if (fDefNo === 253) {
      format = 'timestamp'
    }
    else if (type === rawType && type !== 'enum' && type !== 'byte') {
      format = type === 'sint32' && definition.units === 'semicircles' ? 'coordinate' : 'number'
    }
    fields.push({ definition, offset, rawType, invalid, format })
  }
  return { size, fields }
}

function readSample(
  view: DataView,
  start: number,
  littleEndian: boolean,
  layout: RecordLayout,
  options: FitParserOptions,
  state: DecoderState,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  for (const field of layout.fields) {
    const value = readScalar(view, start + field.offset, field.rawType, littleEndian)
    const valid = value !== field.invalid && !Number.isNaN(value)
    if (field.format === 'timestamp') {
      // A following compressed record uses this timestamp, even across layouts.
      state.lastTimestamp = valid ? value : undefined
    }
    if (!valid) {
      continue
    }
    const { definition } = field
    switch (field.format) {
      case 'timestamp':
        fields[definition.name] = timestampDate(value)
        break
      case 'coordinate':
        fields[definition.name] = coordinateDegrees(value)
        break
      case 'number':
        fields[definition.name] = scaledValue(value, definition.scale, definition.offset)
        break
      case 'profile':
        fields[definition.name] = formatFieldValue(value, definition, options, fields)
        break
    }
  }
  return fields
}

export function readRecord(
  blob: Uint8Array,
  messageTypes: MessageTypeDefinition[],
  developerFields: any[],
  startIndex: number,
  options: FitParserOptions,
  startDate: number | undefined,
  pausedTime: number,
  dataView: DataView = new DataView(blob.buffer, blob.byteOffset, blob.byteLength),
  decoderState: DecoderState = {},
  dataEnd: number = dataView.byteLength,
  trackEdits = false,
): {
  messageType: MessageName | 'definition' | ''
  nextIndex: number
  message?: any
  globalMessageNumber?: number
  littleEndian?: boolean
  compressedTimestamp?: number
  rawFields?: RawFieldValue[]
  rawDeveloperFields?: RawDeveloperFieldValue[]
  unmappedFields?: RawFieldValue[]
  unmappedDeveloperFields?: RawDeveloperFieldValue[]
  editableFields?: EditableFields
} {
  if (startIndex < 0 || startIndex >= dataEnd) {
    throw recordError('Invalid FIT record bounds', startIndex)
  }
  const recordHeader = blob[startIndex]
  let localMessageType = recordHeader & 15
  const isCompressedTimestamp
    = (recordHeader & CompressedHeaderMask) === CompressedHeaderMask
  const reservedHeaderBit = !isCompressedTimestamp && (recordHeader & 0x10) !== 0
  const strictHeaders = options.strict || retainsRawMessages(options)

  if (isCompressedTimestamp) {
    // compressed timestamp

    localMessageType = (recordHeader & CompressedLocalMsgNumMask) >> 5
  }
  else if ((recordHeader & 64) === 64) {
    // is definition message
    // startIndex + 1 is reserved

    const requireCompleteDefinition = strictHeaders || reservedHeaderBit
    if (requireCompleteDefinition && startIndex + 6 > dataEnd) {
      throw recordError('Invalid FIT definition bounds', startIndex, recordHeader)
    }

    const hasDeveloperData = (recordHeader & 32) === 32
    const lEnd = blob[startIndex + 2] === 0
    const numberOfFields = blob[startIndex + 5]
    const nativeDefinitionsEnd = startIndex + 6 + numberOfFields * 3
    if (
      requireCompleteDefinition
      && (
        (strictHeaders && reservedHeaderBit)
        || blob[startIndex + 1] !== 0
        || blob[startIndex + 2] > 1
        || nativeDefinitionsEnd > dataEnd
        || (hasDeveloperData && nativeDefinitionsEnd + 1 > dataEnd)
      )
    ) {
      throw recordError('Invalid FIT definition', startIndex, recordHeader)
    }
    const numberOfDeveloperDataFields = hasDeveloperData
      ? blob[startIndex + 5 + numberOfFields * 3 + 1]
      : 0
    const definitionEnd = nativeDefinitionsEnd
      + (hasDeveloperData ? 1 + numberOfDeveloperDataFields * 3 : 0)
    if (requireCompleteDefinition && definitionEnd > dataEnd) {
      throw recordError('Invalid FIT developer definition bounds', startIndex, recordHeader)
    }

    const mTypeDef: LocalDefinition = {
      littleEndian: lEnd,
      globalMessageNumber: addEndian(lEnd, [
        blob[startIndex + 3],
        blob[startIndex + 4],
      ]),
      numberOfFields: numberOfFields + numberOfDeveloperDataFields,
      fieldDefs: [],
      developerFieldDefs: [],
      rawData: [],
      // A later data header may use the reserved bit with an ordinary
      // definition. Do not extend legacy partial-record recovery to that case.
      completeDefinition: startIndex + 6 <= dataEnd
        && blob[startIndex + 1] === 0
        && blob[startIndex + 2] <= 1
        && definitionEnd <= dataEnd,
      reservedHeaderBit,
    }

    const message = getFitMessage(mTypeDef.globalMessageNumber)
    for (let i = 0; i < numberOfFields; i++) {
      const fDefIndex = startIndex + 6 + i * 3
      const baseType = blob[fDefIndex + 2]
      const fieldNumber = blob[fDefIndex]
      const fieldSize = blob[fDefIndex + 1]
      const wireType = getFitBaseType(baseType)
      const {
        field,
        type,
        baseType: profileBaseType,
        array,
        scale,
        offset,
        units,
      } = message.getAttributes(blob[fDefIndex])
      // Narrow producer interoperability case: only the shared, non-sentinel
      // temperature range is decoded below. All original bytes remain unmapped.
      const unsignedTemperature = mTypeDef.globalMessageNumber === 20
        && fieldNumber === 13 && fieldSize === 1
        && profileBaseType === 'sint8' && wireType === 'uint8'
      const profileCompatible = unsignedTemperature || areProfileBaseTypesCompatible(
        profileBaseType,
        wireType,
      )
      const fDef: FieldDefinition = {
        type: profileCompatible ? type : wireType ?? '',
        rawType: wireType,
        fDefNo: fieldNumber,
        size: fieldSize,
        array: profileCompatible
          ? array === true || String(type).endsWith('_array')
          : false,
        endianAbility: (baseType & 128) === 128,
        littleEndian: lEnd,
        baseTypeNo: baseType,
        name: profileCompatible ? field : '',
        dataType: getFitMessageBaseType(baseType & 15),
        scale: profileCompatible ? scale : null,
        offset: profileCompatible ? offset : 0,
        units: profileCompatible ? units : '',
        requiresBoundedDataView: requiresBoundedEndianDataView(
          wireType,
          fieldSize,
        ),
      }

      mTypeDef.fieldDefs.push(fDef)
    }

    for (let i = 0; i < numberOfDeveloperDataFields; i++) {
      const fDefIndex = startIndex + 6 + numberOfFields * 3 + 1 + i * 3
      mTypeDef.developerFieldDefs?.push({
        fieldDefinitionNumber: blob[fDefIndex],
        size: blob[fDefIndex + 1],
        developerDataIndex: blob[fDefIndex + 2],
      })
    }

    mTypeDef.rawData = Array.from(
      { length: mTypeDef.numberOfFields },
      () => InvalidFieldData,
    )
    mTypeDef.recordLayout = prepareRecordLayout(mTypeDef, options)
    messageTypes[localMessageType] = mTypeDef

    const nextIndex = startIndex + 6 + mTypeDef.numberOfFields * 3
    const nextIndexWithDeveloperData = nextIndex + 1

    return {
      messageType: 'definition',
      nextIndex: hasDeveloperData ? nextIndexWithDeveloperData : nextIndex,
    }
  }

  // Some existing producer files set bit 4 without changing the record layout.
  // Recover only that bit in ordinary decoding; bit 5 and strict/raw parsing
  // retain their previous rejection policy. Never rewrite the source bytes.
  if (!isCompressedTimestamp && ((recordHeader & 0x20) !== 0 || (strictHeaders && reservedHeaderBit))) {
    throw recordError('Invalid FIT data record header', startIndex, recordHeader)
  }

  const messageType: LocalDefinition = messageTypes[localMessageType]
  if (!messageType) {
    throw Object.assign(recordError('FIT data record has no local definition', startIndex, recordHeader), {
      localMessageType,
    })
  }
  const reservedHeaderCompatibility = reservedHeaderBit || messageType.reservedHeaderBit
  if (reservedHeaderCompatibility && !messageType.completeDefinition) {
    throw recordError('Invalid FIT definition for reserved header compatibility', startIndex, recordHeader)
  }

  const layout = messageType.recordLayout
  if (!trackEdits && layout && !isCompressedTimestamp && !reservedHeaderCompatibility && supportsRecordLayout(options)) {
    const nextIndex = startIndex + 1 + layout.size
    // Partial records must retain the existing per-field recovery behavior.
    if (nextIndex <= dataEnd && nextIndex <= dataView.byteLength && nextIndex <= blob.length) {
      return {
        globalMessageNumber: messageType.globalMessageNumber,
        littleEndian: messageType.littleEndian,
        messageType: 'record',
        nextIndex,
        message: readSample(dataView, startIndex + 1, messageType.littleEndian, layout, options, decoderState),
      }
    }
  }

  let messageSize = 0
  let readDataFromIndex = startIndex + 1
  const fields: any = {}
  const message = getFitMessage(messageType.globalMessageNumber)
  const developerFieldDefs = messageType.developerFieldDefs ?? []
  const editableFields: EditableFields | undefined = trackEdits && message.name
    && message.name !== 'developer_data_id' && message.name !== 'field_description'
    ? new Map()
    : undefined
  const totalFieldCount = messageType.fieldDefs.length + developerFieldDefs.length
  const includeRawMessage = retainsRawMessage(options, messageType.globalMessageNumber)
  const includeRawDeveloperFields = options.includeRawDeveloperFields === true
    || (Array.isArray(options.includeRawDeveloperFields)
      && options.includeRawDeveloperFields.includes(messageType.globalMessageNumber))
  const rawFields: RawFieldValue[] | undefined = includeRawMessage ? [] : undefined
  const rawDeveloperFields: RawDeveloperFieldValue[] | undefined
    = includeRawDeveloperFields || includeRawMessage ? [] : undefined
  const unmappedFields: RawFieldValue[] | undefined
    = options.includeUnmappedMessages ? [] : undefined
  const unmappedDeveloperFields: RawDeveloperFieldValue[] | undefined
    = options.includeUnmappedMessages ? [] : undefined
  if (strictHeaders || reservedHeaderCompatibility) {
    const nativeSize = messageType.fieldDefs.reduce((total, field, index) => (
      total + (isCompressedTimestamp && index === 0 && field.fDefNo === 253 ? 0 : field.size)
    ), 0)
    const developerSize = developerFieldDefs.reduce((total, field) => total + field.size, 0)
    if (startIndex + 1 + nativeSize + developerSize > dataEnd) {
      throw recordError('Invalid FIT data record bounds', startIndex, recordHeader)
    }
  }

  const rawData = messageType.rawData
    ?? (messageType.rawData = Array.from(
      { length: totalFieldCount },
      () => InvalidFieldData,
    ))
  let validFieldCount = 0
  for (let i = 0; i < messageType.fieldDefs.length; i++) {
    const fDef = messageType.fieldDefs[i]
    if (isCompressedTimestamp && i === 0 && fDef.fDefNo === 253) {
      rawData[i] = InvalidFieldData
      continue
    }
    const unsignedTemperature = messageType.globalMessageNumber === 20
      && fDef.fDefNo === 13 && fDef.size === 1
      && fDef.type === 'sint8' && fDef.rawType === 'uint8'
    const preserveNative = !isOutputFieldName(fDef.name) || unsignedTemperature
    if (
      (rawFields || (unmappedFields && preserveNative))
      && readDataFromIndex + fDef.size <= dataEnd
    ) {
      const rawField = {
        fieldDefinitionNumber: fDef.fDefNo,
        baseType: fDef.baseTypeNo,
        rawValue: Array.from(blob.subarray(
          readDataFromIndex,
          readDataFromIndex + fDef.size,
        )),
      }
      rawFields?.push(rawField)
      if (preserveNative) {
        unmappedFields?.push(rawField)
      }
    }
    const data = unsignedTemperature && blob[readDataFromIndex] >= 127
      ? InvalidFieldData
      : readData(blob, dataView, fDef, readDataFromIndex)

    if (
      data !== InvalidFieldData
      && !isInvalidValue(data, fDef.type)
      && !isInvalidBaseTypeValue(data, fDef.baseTypeNo)
    ) {
      rawData[i] = data
      validFieldCount++
      if (editableFields && isOutputFieldName(fDef.name)) {
        const location = editableFields.has(fDef.name)
          ? undefined
          : { definition: fDef, byteOffset: readDataFromIndex }
        editableFields.set(fDef.name, location)
      }
      if (!isCompressedTimestamp && fDef.fDefNo === 253) {
        decoderState.lastTimestamp = typeof data === 'number' ? data : undefined
      }
    }
    else {
      rawData[i] = InvalidFieldData
      if (!isCompressedTimestamp && fDef.fDefNo === 253) {
        decoderState.lastTimestamp = undefined
      }
    }

    readDataFromIndex += fDef.size
    messageSize += fDef.size
  }

  for (let i = 0; i < developerFieldDefs.length; i++) {
    const developerFieldDef = developerFieldDefs[i]
    const rawDataIndex = messageType.fieldDefs.length + i
    // Resolve before deciding whether raw retention is needed. A resolved
    // description can still have no usable output name, including after cache use.
    const fDef = resolveDeveloperFieldDefinition(
      developerFieldDef,
      messageType.littleEndian,
      developerFields,
      options,
    )
    const preserveDeveloper = !fDef || !isOutputFieldName(fDef.name)
    if (
      (rawDeveloperFields || (unmappedDeveloperFields && preserveDeveloper))
      && readDataFromIndex + developerFieldDef.size <= dataEnd
    ) {
      const rawDeveloperField: RawDeveloperFieldValue = {
        developerDataIndex: developerFieldDef.developerDataIndex,
        fieldDefinitionNumber: developerFieldDef.fieldDefinitionNumber,
        rawValue: Array.from(blob.subarray(
          readDataFromIndex,
          readDataFromIndex + developerFieldDef.size,
        )),
      }
      rawDeveloperFields?.push(rawDeveloperField)
      if (preserveDeveloper) {
        unmappedDeveloperFields?.push(rawDeveloperField)
      }
    }

    if (fDef) {
      const data = readData(blob, dataView, fDef, readDataFromIndex)
      if (
        data !== InvalidFieldData
        && !isInvalidValue(data, fDef.type)
        && !isInvalidBaseTypeValue(data, fDef.baseTypeNo)
      ) {
        rawData[rawDataIndex] = data
        validFieldCount++
      }
      else {
        rawData[rawDataIndex] = InvalidFieldData
      }
    }
    else {
      rawData[rawDataIndex] = InvalidFieldData
    }

    readDataFromIndex += developerFieldDef.size
    messageSize += developerFieldDef.size
  }

  for (let i = 0; i < messageType.fieldDefs.length; i++) {
    const data = rawData[i]
    if (data === InvalidFieldData) {
      continue
    }
    const fDef = messageType.fieldDefs[i]
    if (isOutputFieldName(fDef.name)) {
      fields[fDef.name] = data
    }
  }

  for (let i = 0; i < developerFieldDefs.length; i++) {
    const data = rawData[messageType.fieldDefs.length + i]
    const fDef = developerFieldDefs[i].resolvedFieldDef
    if (data === InvalidFieldData || !fDef) {
      continue
    }
    const field = fDef.name
    if (field !== 'unknown' && field !== '') {
      fields[field] = data
    }
  }

  for (let i = 0; i < messageType.fieldDefs.length; i++) {
    const data = rawData[i]
    if (data === InvalidFieldData) {
      continue
    }
    const fDef = messageType.fieldDefs[i]
    if (isOutputFieldName(fDef.name)) {
      fields[fDef.name] = formatFieldValue(data, fDef, options, fields)
    }
  }

  for (let i = 0; i < developerFieldDefs.length; i++) {
    const data = rawData[messageType.fieldDefs.length + i]
    const fDef = developerFieldDefs[i].resolvedFieldDef
    if (data === InvalidFieldData || !fDef) {
      continue
    }
    const field = fDef.name
    if (field !== 'unknown' && field !== '') {
      fields[field] = formatFieldValue(data, fDef, options, fields)
      // A decoded developer value takes precedence over a native name.
      editableFields?.delete(field)
    }
  }

  let compressedTimestamp: number | undefined
  if (isCompressedTimestamp) {
    const previousTimestamp = decoderState.lastTimestamp
    if (previousTimestamp === undefined) {
      if (!options.force || options.strict) {
        throw recordError('Compressed timestamp requires a previous timestamp', startIndex, recordHeader)
      }
    }
    else {
      const timeOffset = recordHeader & CompressedTimestampMask
      const previousOffset = previousTimestamp & CompressedTimestampMask
      const rollover = timeOffset < previousOffset ? 0x20 : 0
      const timestamp
        = previousTimestamp - previousOffset + timeOffset + rollover
      if (timestamp >= 0xFFFFFFFF) {
        throw recordError('Compressed timestamp exceeds FIT uint32 range', startIndex, recordHeader)
      }
      decoderState.lastTimestamp = timestamp
      compressedTimestamp = timestamp
      fields.timestamp = new Date(timestamp * 1000 + GarminTimeOffset)
      validFieldCount++
    }
  }

  if (validFieldCount > 0 && message.name === 'record' && options.elapsedRecordField) {
    editableFields?.delete('elapsed_time')
    editableFields?.delete('timer_time')
    fields.elapsed_time = ((fields.timestamp as any) - (startDate || 0)) / 1000
    fields.timer_time = fields.elapsed_time - pausedTime
  }

  // Developer fields can overwrite native metadata. Preserve those values in
  // the output, but never coerce invalid identities into descriptor cache keys.
  if (
    message.name === 'field_description'
    && Number.isInteger(fields.developer_data_index)
    && fields.developer_data_index >= 0 && fields.developer_data_index <= 0xFF
    && Number.isInteger(fields.field_definition_number)
    && fields.field_definition_number >= 0 && fields.field_definition_number <= 0xFF
  ) {
    developerFields[fields.developer_data_index]
      = developerFields[fields.developer_data_index] || []
    developerFields[fields.developer_data_index][
      fields.field_definition_number
    ] = fields
  }

  const isMonitoring = message.name === 'monitoring'
  const canCollectEarlyMonitoringTimes = decoderState.monitoringTimestamp === undefined
    && !options.rawMessagesOnly
  if (isMonitoring || (canCollectEarlyMonitoringTimes && message.name === 'monitoring_info')) {
    const timestampFieldIndex = messageType.fieldDefs.findIndex(
      fieldDefinition => fieldDefinition.fDefNo === 253,
    )
    const rawTimestamp = rawData[timestampFieldIndex]
    const timestampDefinition = messageType.fieldDefs[timestampFieldIndex]
    const isNativeFullTimestamp = timestampDefinition?.rawType === 'uint32'
      && timestampDefinition.size === 4

    if (typeof rawTimestamp === 'number') {
      if (isMonitoring) {
        // The later native timestamp bounds the early samples. A window shorter
        // than one rollover gives each short timestamp at most one possible time.
        if (isNativeFullTimestamp && decoderState.earlyMonitoringTimes) {
          recoverEarlyMonitoringTimestamps(decoderState.earlyMonitoringTimes, rawTimestamp)
        }
        decoderState.earlyMonitoringTimes = undefined
        decoderState.monitoringInfoTimestamp = undefined
        decoderState.monitoringTimestamp = rawTimestamp
        fields.timestamp = new Date(rawTimestamp * 1000 + GarminTimeOffset)
      }
      else if (isNativeFullTimestamp) {
        decoderState.monitoringInfoTimestamp = rawTimestamp
      }
    }
    else if (isMonitoring) {
      // Zero is a valid timestamp16. Use the existing monitoring clock once set.
      if (
        typeof fields.timestamp16 === 'number'
        && decoderState.monitoringTimestamp !== undefined
        && !fields.timestamp
      ) {
        decoderState.monitoringTimestamp = advanceMonitoringTimestamp(
          decoderState.monitoringTimestamp,
          fields.timestamp16,
        )
        fields.timestamp = new Date(decoderState.monitoringTimestamp * 1000 + GarminTimeOffset)
      }
      else if (canCollectEarlyMonitoringTimes) {
        if (compressedTimestamp !== undefined) {
          // A decoded header time can check ordering without supplying an anchor.
          (decoderState.earlyMonitoringTimes ??= []).push(compressedTimestamp)
        }
        else if (decoderState.monitoringInfoTimestamp !== undefined && !fields.timestamp) {
          const shortTimestampIndex = messageType.fieldDefs.findIndex(
            fieldDefinition => fieldDefinition.fDefNo === 26
              && fieldDefinition.rawType === 'uint16'
              && fieldDefinition.size === 2,
          )
          const shortTimestamp = rawData[shortTimestampIndex]
          if (typeof shortTimestamp === 'number' && shortTimestamp === fields.timestamp16) {
            const reference = decoderState.monitoringInfoTimestamp
            const times = decoderState.earlyMonitoringTimes ??= []
            times.push({
              reference,
              seconds: advanceMonitoringTimestamp(reference, shortTimestamp),
              sample: fields,
            })
          }
        }
      }
    }
  }

  return {
    globalMessageNumber: messageType.globalMessageNumber,
    littleEndian: messageType.littleEndian,
    compressedTimestamp,
    messageType: message.name,
    nextIndex: startIndex + messageSize + 1,
    message: fields,
    rawFields,
    rawDeveloperFields,
    editableFields: editableFields?.size ? editableFields : undefined,
    unmappedFields: unmappedFields && unmappedFields.length > 0 ? unmappedFields : undefined,
    unmappedDeveloperFields: unmappedDeveloperFields && unmappedDeveloperFields.length > 0
      ? unmappedDeveloperFields
      : undefined,
  }
}

export function getArrayBuffer(buffer: ArrayBuffer | Buffer): ArrayBuffer {
  if (buffer instanceof ArrayBuffer) {
    return buffer
  }
  const ab = new ArrayBuffer(buffer.length)
  const view = new Uint8Array(ab)
  for (let i = 0; i < buffer.length; ++i) {
    view[i] = buffer[i]
  }
  return ab
}

export function calculateCRC(
  blob: Uint8Array,
  start: number,
  end: number,
): number {
  const crcTable = [
    0x0000,
    0xCC01,
    0xD801,
    0x1400,
    0xF001,
    0x3C00,
    0x2800,
    0xE401,
    0xA001,
    0x6C00,
    0x7800,
    0xB401,
    0x5000,
    0x9C01,
    0x8801,
    0x4400,
  ]

  let crc = 0
  for (let i = start; i < end; i++) {
    const byteVal = blob[i]
    let tmp = crcTable[crc & 0xF]
    crc = (crc >> 4) & 0x0FFF
    crc = crc ^ tmp ^ crcTable[byteVal & 0xF]
    tmp = crcTable[crc & 0xF]
    crc = (crc >> 4) & 0x0FFF
    crc = crc ^ tmp ^ crcTable[(byteVal >> 4) & 0xF]
  }

  return crc
}
