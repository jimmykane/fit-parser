import { readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const fixtures = ['example', 'road-with-power', 'triathlon_summary_first', 'downhill', 'batt']
const warmups = 6
const iterations = 60
const reference = process.argv[2]
const builds = [{ name: 'current', root: '.' }]
if (reference) {
  builds.unshift({ name: 'reference', root: reference })
}

const parsers = await Promise.all(builds.map(async ({ name, root }) => {
  const entry = pathToFileURL(path.resolve(root, 'dist/fit-parser.js'))
  const { default: Parser } = await import(entry.href)
  return { name, Parser }
}))

async function measure(file, mode) {
  const bytes = await readFile(new URL(`../examples/${file}.fit`, import.meta.url))
  const input = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const samples = parsers.map(() => [])
  const outputs = []
  for (const { Parser } of parsers) {
    outputs.push(await new Parser({ mode }).parseAsync(input))
  }
  if (reference && !isDeepStrictEqual(outputs[0], outputs[1])) {
    throw new Error(`Parser output differs for ${file} in ${mode} mode`)
  }
  const records = outputs[0].records.length
  outputs.length = 0

  for (let round = 0; round < warmups + iterations; round++) {
    // Alternate the first build to spread JIT and GC effects across both.
    for (let i = 0; i < parsers.length; i++) {
      const index = (round + i) % parsers.length
      const { Parser } = parsers[index]
      const start = performance.now()
      await new Parser({ mode }).parseAsync(input)
      const elapsed = performance.now() - start
      if (round >= warmups) {
        samples[index].push(elapsed)
      }
    }
  }

  return samples.map((times, i) => {
    times.sort((a, b) => a - b)
    const medianMs = (times[iterations / 2 - 1] + times[iterations / 2]) / 2
    const p95Ms = times[Math.ceil(iterations * 0.95) - 1]
    return { build: parsers[i].name, file, records, medianMs, p95Ms, recordsPerSecond: Math.round(records * 1000 / medianMs) }
  })
}

const results = []
for (const mode of ['list', 'both']) {
  const rows = []
  for (const file of fixtures) {
    rows.push(...await measure(file, mode))
  }
  const totals = {}
  for (const row of rows) {
    totals[row.build] = (totals[row.build] ?? 0) + row.medianMs
  }
  const timeSavedPercent = reference ? (1 - totals.current / totals.reference) * 100 : undefined
  results.push({ mode, rows, sumOfMediansMs: totals, timeSavedPercent })
}
process.stdout.write(`${JSON.stringify({ node: process.version, warmups, iterations, results }, null, 2)}\n`)
