import type { EditableField, EditableFields } from './binary.js'
import type { FitParserOptions } from './fit-parser.js'
import type { ParsedFit } from './fit_types.js'
import { calculateCRC, writeEditedField } from './binary.js'

interface Snapshot {
  path: string
  entries: [string, unknown][]
  length?: number
  time?: number
}

interface Edit {
  path: string
  value: number | string
}

const rawCollections = new Set(['raw_messages', 'raw_developer_fields', 'unmapped_messages'])

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null
}

function propertyPath(parent: object, path: string, key: string): string {
  return Array.isArray(parent) ? `${path}[${key}]` : `${path}.${key}`
}

function hasSameShape(value: object, snapshot: Snapshot): boolean {
  return (Array.isArray(value) ? value.length === snapshot.length : snapshot.length === undefined)
    && Object.keys(value).length === snapshot.entries.length
    && snapshot.entries.every(([key]) => Object.prototype.hasOwnProperty.call(value, key))
}

/** Retains the original object graph and source for one editable parse result. */
export class FitEditState {
  private readonly snapshots = new Map<object, Snapshot>()

  constructor(
    private readonly fit: ParsedFit,
    private readonly source: Uint8Array<ArrayBuffer>,
    private readonly fields: WeakMap<object, EditableFields>,
  ) {
    this.capture(fit, '$')
  }

  save(
    options: FitParserOptions,
    reparse: (bytes: ArrayBuffer) => ParsedFit,
  ): Uint8Array<ArrayBuffer> {
    const edits = this.collectEdits()
    const output = this.source.slice()
    if (edits.size === 0) {
      return output
    }

    const view = new DataView(output.buffer)
    const written = new Map<EditableField, number | string>()
    for (const [field, { path, value }] of edits) {
      try {
        written.set(field, writeEditedField(output, view, field, value, options))
      }
      catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw Object.assign(new Error(`Cannot save FIT edit at ${path}: ${reason}`), { cause: error })
      }
    }

    const crcOffset = output.length - 2
    view.setUint16(crcOffset, calculateCRC(output, 0, crcOffset), true)
    this.verify(this.fit, reparse(output.buffer), written, new Map())
    return output
  }

  private capture(value: object, path: string): void {
    if (this.snapshots.has(value)) {
      return
    }

    const snapshot: Snapshot = { path, entries: Object.entries(value) }
    if (value instanceof Date) {
      snapshot.time = value.getTime()
    }
    if (Array.isArray(value)) {
      snapshot.length = value.length
    }
    this.snapshots.set(value, snapshot)
    for (const [key, child] of snapshot.entries) {
      if (isObject(child)) {
        this.capture(child, propertyPath(value, path, key))
      }
    }
  }

  private collectEdits(): Map<EditableField, Edit> {
    const edits = new Map<EditableField, Edit>()
    for (const [message, snapshot] of this.snapshots) {
      if (!hasSameShape(message, snapshot)) {
        throw new Error(`Cannot save FIT edit at ${snapshot.path}: properties or records were added or removed`)
      }
      if (message instanceof Date && !Object.is(message.getTime(), snapshot.time)) {
        throw new Error(`Cannot save FIT edit at ${snapshot.path}: timestamp edits are unsupported`)
      }

      const values = message as Record<string, unknown>
      for (const [key, original] of snapshot.entries) {
        const value = values[key]
        if (Object.is(value, original)) {
          continue
        }

        const path = propertyPath(message, snapshot.path, key)
        const field = this.fields.get(message)?.get(key)
        if (!field || (typeof original !== 'number' && typeof original !== 'string')
          || (typeof value !== 'number' && typeof value !== 'string')) {
          throw new Error(`Cannot save FIT edit at ${path}: expected an in-place edit to an existing native scalar field`)
        }
        const previous = edits.get(field)
        if (previous && !Object.is(previous.value, value)) {
          throw new Error(`Cannot save FIT edit at ${path}: conflicts with ${previous.path}`)
        }
        edits.set(field, { path, value })
      }
    }
    return edits
  }

  private verify(
    original: object,
    actual: unknown,
    written: ReadonlyMap<EditableField, number | string>,
    visited: Map<object, object>,
  ): void {
    const snapshot = this.snapshots.get(original)!
    const prior = visited.get(original)
    if (prior && prior === actual) {
      return
    }
    if (
      prior || !isObject(actual) || !hasSameShape(actual, snapshot)
      || (original instanceof Date && !(actual instanceof Date && Object.is(snapshot.time, actual.getTime())))
    ) {
      throw new Error(`FIT edits changed the decoded structure at ${snapshot.path}`)
    }
    visited.set(original, actual)

    const decoded = actual as Record<string, unknown>
    for (const [key, value] of snapshot.entries) {
      if (original === this.fit && rawCollections.has(key)) {
        // The raw views may contain the edited bytes.
        continue
      }
      const field = this.fields.get(original)?.get(key)
      if (isObject(value)) {
        this.verify(value, decoded[key], written, visited)
      }
      else if (!Object.is((field && written.get(field)) ?? value, decoded[key])) {
        throw new Error(`FIT edits changed the decoded value unexpectedly at ${propertyPath(original, snapshot.path, key)}`)
      }
    }
  }
}
