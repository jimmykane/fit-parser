# Agent Instructions

## Commits

- Every new agent-created Git commit must be signed. Use the existing configured signer (`git commit -S`), or an already authorized GitHub-native signed publication after running the applicable checks. Verify the signature, parent and reviewed tree, and verify GitHub reports the commit as Verified after an authorized push. If signing is unavailable, preserve the work and resolve the blocker privately. Never fall back to unsigned commits, use `--no-gpg-sign`, disable signing, alter signing credentials or rewrite history without separate owner authorization.

## Pull requests

- Link issue-related PRs using ordinary references for partial or staged work. On a PR targeting the default branch `main`, use `Closes #123` for each fully completed linked issue whose acceptance checks passed and whose agreed delivery milestone is the merge. Leave issues awaiting publication, downstream validation, or other work open with an ordinary reference. Verify native closure after the authorized merge; direct issue-state changes require owner authorization.
- When mentioning a pull request number in a reply to the user, always include the pull request's title alongside the number.

## Garmin FIT SDK and profile changes

- Keep the official Garmin FIT SDK out of fit-parser, sports-lib, and Quantified Self, including their dependency
  trees and vendored code. This applies to development, tests, builds, and runtime. When needed for investigation,
  run it only as a standalone tool outside those repositories and their dependency trees.
- Do not copy, transcribe, or generate project mappings or test expectations from the SDK, its profile workbook,
  its headers, or its tool output. This includes tables republished by other libraries and old fit-parser releases
  that inherited those tables. Do not add scripts or CI jobs that fetch or synchronize them.
- For each new or changed mapping, record the independent source in the change description. Verify the field ID,
  name, scale, offset, units, or enum label being changed. Native FIT field definitions establish IDs and wire
  types. For names and conversions, use evidence such as a device export paired with a known setting or value.
  SDK-generated fixtures do not count as independent observations. Leave an unsupported addition out.
- Do not add SDK links, version references, or instructions to use the SDK to product docs, examples, source
  comments, tests, or release notes as part of routine changes. Preserve accurate provenance disclosures and
  required notices. Garmin device names, manufacturer IDs, and public API identifiers remain valid.
