# Change Log

## 7.2.0 - 2026-12-23

### Performance

- Share a mathematically generated 256-entry CRC-16/ARC lookup table between
  the standalone FIT encoder and raw reader. Each checksum uses one lookup
  per byte, with a specialized path for byte arrays.
- In local Node.js benchmarks, raw-reader checksum calculation on 10 MiB took
  about half the previous time. For a synthetic activity with 36,000 records,
  encoder finalization took 76% less time and complete encoding took 26% less
  time. Performance gains vary with the input and runtime.

### Documentation

- Record the CRC-16/ARC mathematical parameters, table derivation, and public
  checksum reference vectors in the source and user guides.

### Compatibility

- Preserve byte-for-byte encoder output and raw-reader validation behavior.
  Direct comparison of 55,286 FIT corpus inputs found identical checksums and
  raw-reader outcomes. The existing encoder and raw-reader APIs remain compatible.

## 7.1.0 - 2026-12-19

### Added

- Enable `editable: true` on `FitParser` to save edits to existing numeric, enum,
  and string fields with `parser.save(parsed)`. Saving uses the original FIT bytes
  to preserve message layout, unknown fields, developer data, and compressed
  timestamps. Editable parsing validates the source structure and checksums, and
  saving rejects unsupported edits.

## 7.0.0 - 2026-12-16

### Performance

- Reuse field layouts for repeated activity records and avoid temporary
  arrays when reading numeric fields. Parsing time fell by more than 50%
  on five activity examples in Node.js and Chromium. Gains vary by file
  and parser options.
- Repeated parsing in `both` mode can use more peak process memory. The
  measured heap size of retained results was nearly unchanged.

### Compatibility

- The public API, TypeScript declarations, FIT profile and dependencies
  are unchanged. Applications using 6.2.12 can upgrade without code changes.

## 6.2.12 - 2026-12-07

### Fixed

- Recover early `timestamp16` monitoring samples when a preceding
  `monitoring_info` timestamp and the next full monitoring timestamp bound
  an ordered sequence within one 16-bit rollover period.

## 6.2.11 - 2026-12-06

### Fixed

- Reconstruct the full timestamp when a FIT monitoring sample has a valid
  `timestamp16` value of `0` at rollover.

## 6.2.10 - 2026-11-17

### Documentation

- Simplify profile-maintenance and encoding documentation and update the
  product-lookup regression comments.

### Compatibility

- Parser behavior, profile mappings, public APIs, and generated types are unchanged.

## 6.2.9 - 2026-11-14

### Fixed

- End profile string fields at their null terminator. Devices may leave other
  bytes in the rest of a fixed-size string field: Garmin watches do in workout
  step notes, so a note of "Easy" was decoded with the workout's name and other
  bytes appended.

### Compatibility

- Profile strings with bytes after their terminator now decode without them.
  Strings that fill their field, or are padded with nulls, are unchanged.
- Developer-field strings are unchanged: they still keep every non-null byte.

## 6.2.8 - 2026-11-13

### Security

- Prevent prototype pollution through crafted FIT developer-field metadata by
  requiring both descriptor-cache indexes to be integer bytes before access.
  Reported by jhwarnock (GHSA-gjg8-qvmp-pvp2).

### Compatibility

- Invalid descriptor identities are not registered for semantic lookup; decoded
  metadata and retained raw bytes remain available. Valid developer-field
  decoding, public APIs and serialized-output fields are unchanged.
- No historical activity reparse or stored-data migration is required. Consumers
  accepting untrusted FIT files should upgrade to this release.

## 6.2.7 - 2026-10-30

### Fixed

- Write the correct FIT 2.0 protocol header byte (`0x20`) by default in
  `FitEncoder`, so default output passes the strict raw reader's header and CRC checks.

### Compatibility

- Newly encoded files have a corrected protocol header and header CRC. Message
  definitions, values, profile version and explicitly supplied protocol bytes
  are unchanged. Consumers comparing exact encoded bytes must update their expectations.
- Input parsing and validation are unchanged. No historical activity reparse or
  data migration is required; regenerate previously encoded exports to correct their headers.

### Documentation

- Add the searchable API reference and consumer guides for parsing, options,
  validation, raw fields, encoding and decoded values.

## 6.2.6 - 2026-10-30

### Fixed

- Include `byteOffset` and the raw `recordHeader` byte on structural record-decoding
  errors, including invalid headers, definitions, record bounds and compressed
  timestamp failures. Missing-local-definition errors retain `localMessageType`.
- Keep offsets relative to the supplied input, including preceding files in
  `parseFilesAsync()` and respecting Buffer views. Omit `recordHeader` when the
  attempted position is outside the FIT data section.

### Compatibility

- Existing error messages, callback behavior, successful output and validation
  are unchanged. Diagnostics describe where decoding stopped; they do not repair
  malformed input. File-level validation errors keep their existing representation.
- No data migration or historical activity reparse is required.

## 6.2.5 - 2026-10-29

### Fixed

- Include `byteOffset` and `localMessageType` on the existing missing-local-definition
  decoder error. Offsets identify the failing header relative to the caller's
  input, including preceding files in `parseFilesAsync()` and respecting Buffer views.

### Compatibility

- Existing error messages, callback behavior, successful output and validation
  are unchanged. Diagnostics report where parsing stopped; they do not locate
  an earlier malformed record or automatically repair the source.
- No data migration or historical activity reparse is required.

## 6.2.4 - 2026-10-29

### Fixed

- Add 20 documented Garmin product mappings, including Forerunner 970 and
  570, newer fēnix and Approach variants, Enduro 4, Cirqa Smart Band and
  TrainingPeaks Virtual. The maintained table now covers 499 product
  identifiers.

### Compatibility

- Public lookup helpers can now resolve the added identifiers. Numeric
  `product` fields, explicit `product_name` fields and activity measurements
  retain their existing decoding and representation.
- Existing parsed files need no data migration. Consumers that persist a
  resolved device label can refresh it from its retained product identifier,
  or reparse the original file to refresh that label.

## 6.2.3 - 2026-10-20

### Fixed

- Decode supported numeric FIT base types when a producer omits the endian
  flag from the type byte. Message architecture still determines byte order.
- Recover affected timestamps, durations and other numeric values in native
  fields, arrays and described developer fields without changing their raw
  type bytes or payloads.

### Compatibility

- No new options, public API or serialized-output fields. Reserved and unknown
  types, incompatible profile types, field bounds and checksum policy retain
  their existing validation.
- Reparse retained source files to recover previously omitted or incorrectly
  decoded values. Already stored results are not changed by installing this
  release; correctly decoded files need no migration.

## 6.2.2 - 2026-10-11

### Fixed

- Restore ordinary decoding of existing Bryton and Magene FIT files whose
  normal record headers set reserved bit 4. Their activity data was readable
  before 5.2.0 and is recovered without modifying the original bytes.
- Require complete definitions and native/developer payloads for messages
  using reserved-header compatibility, including ordinary data records that
  reference a definition with the reserved bit set.

### Compatibility

- Strict parsing, full raw-message retention, and the standalone raw reader
  continue rejecting reserved header bits. Bit 5 in data headers remains
  invalid in all modes. Checksum behavior still follows `force`.
- No new options or parsed output fields. Existing successful imports need no
  migration; retry previously rejected originals with the updated parser.

## 6.2.1 - 2026-10-10

### Added

- Add the opt-in `strict` parser option to require complete files and records,
  valid definitions, and no trailing bytes in every parsing API. Checksum
  validation remains controlled by `force`.

### Fixed

- Apply the same recovery policy to `parseFilesAsync()`, `parseAsync()`, and
  callback parsing. The all-file API now accepts missing CRC bytes with
  `force: true` when `strict` is disabled, and ignores a non-FIT suffix.
- Keep existing decoder behavior, recovery, and output when `strict` is not
  requested, including handling of malformed records and definitions.
- Apply additional definition and record bounds checks only in strict mode.

### Compatibility

- `force` still defaults to `true`; `strict` defaults to `false`.
- `strict: true` requires exactly one file for `parseAsync()` and callback
  parsing, or complete concatenated files for `parseFilesAsync()`.
- Temperature mappings and unit conversions are unchanged.

## 6.2.0 - 2026-10-10

### Added

- Add `parseFilesAsync()` to return every complete FIT file in concatenated
  input as a separate result, with independent decoder state and file order.
- Decode documented session and lap swimming summaries, segment and gear-shift
  counts, lap bounds, metabolic calories, and grade-adjusted speed.
- Retain every battery sample in `batteries` and `messages.battery`, including
  timestamp and capacity percentage when present.
- Add `--all-files` to the external corpus checker to validate appended files.

### Fixed

- Preserve exact bytes for developer fields without usable names in opt-in
  `unmapped_messages`, including fields whose descriptions have been cached.
- Recover unsigned-byte record temperatures from 0 through 126 with normal
  unit conversion, while retaining their original bytes in opt-in output.
- Reject records and definitions extending beyond the declared data section
  when using the complete-file `parseFilesAsync()` API.

### Compatibility

- Existing `parseAsync()` and callback APIs retain their single-file output
  and recovery behavior. Newly supported fields and battery collections are
  additive.
- `parseFilesAsync()` returns a one-element array for ordinary FIT input and
  rejects incomplete files or trailing non-FIT data, even with `force: true`.
  CRC validation follows the caller's `force` option for every file.
- Unsigned temperature bytes from 127 through 255 and other undocumented or
  incompatible fields remain undecoded and available through opt-in retention.

## 6.1.2 - 2026-09-22

### Changed

- Keep the manufacturer, Garmin product, sport, sub-sport, and course-point
  lookup maps in one authoritative internal module shared by the full decoder
  profile and the lightweight `fit-file-parser/profile` entry point.
- Prevent lookup-only consumers from loading the full decoder profile and its
  message definitions.
- Enforce the lookup entry point's dependency graph and a 25 KB minified bundle
  ceiling in the profile checks run by CI.

### Compatibility

- Profile mappings, parsed output, and the public TypeScript API are unchanged.

## 6.1.1 - 2026-09-21

### Added

- Export lookup helpers for FIT manufacturer, Garmin product, sport, and
  sub-sport identifiers from the package root.
- Export the same helpers from the lightweight `fit-file-parser/profile`
  entry point for lookup-only consumers.
- Add reverse sport, sub-sport, and course-point identifier lookups.
- Add lightweight `fit-file-parser/raw` and `fit-file-parser/encoder` entry
  points for profile-independent message scanning and encoding.
- Add a strict raw-message reader with CRC, definition, developer-field, and
  compressed-timestamp validation.
- Export an opt-in Garmin product display-name helper without changing parsed
  `product` or `product_name` fields.
- Decode mountain enduro and mountain downhill sub-sport identifiers.

### Compatibility

- Existing parsed output remains unchanged except that sub-sport IDs 153 and
  154 now resolve to `mountain_enduro` and `mountain_downhill`.
- Existing Garmin product display names ported from SportsLib are preserved.

## 6.0.2 - 2026-09-21

### Changed

- Consolidate the complete message, field, wire-metadata, type, enum, and
  product contract into one static maintained profile.
- Maintain the FIT interoperability profile directly as static project source.
- Preserve decoded output and the public TypeScript surface.

### Added

- Add opt-in `unmapped_messages` preservation, including exact bytes and
  definition metadata, without changing default parsed output.
- Add regression coverage for unknown messages, unknown fields inside known
  messages, the immutable compatibility profile, and default-output stability.
- Add an optional privacy-safe corpus summary for unmapped message/field IDs,
  wire base types, sizes, occurrences, and file counts.
- Document the manual update requirements and corpus verification workflow in
  `PROFILE.md`.

There are no intentional parsed-output or public API changes in this release.
Output parity was verified across 162 checked-in fixture/mode combinations,
8,320 generated malformed endian-definition cases, and both private
long-duration benchmark files.
