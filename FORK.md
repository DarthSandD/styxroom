# Fork maintenance — StyxRoom

StyxRoom is Darren Labs' fork of SuperHive (AGPL-3.0). This file is the contract
for how the fork stays rebranded while still taking upstream changes.

## The rule

Upstream code is never merged straight into a branch. It is brought in through
the rebrand transform so upstream names never reach the tree:

```sh
git fetch upstream main
git checkout -b upstream/sync-$(date +%Y%m%d) upstream/main
node tools/rebrand/rebrand.mjs . room --apply   # rewrite upstream names
node tools/rebrand/rebrand.mjs . room --audit   # must exit 0
git commit -am "chore(sync): mirror upstream <ref> through the rebrand map"
git push origin HEAD                             # open a PR against main
```

Then reconcile conflicts in the PR. The transform is deterministic, so the same
upstream commit always produces the same fork tree — which is what keeps this
repeatable across releases.

## Why a transform and not a merge

A normal `git merge upstream/main` would reintroduce SuperHive names on every
upstream release. The transform instead applies one ordered rename map
(`tools/rebrand/rebrand.mjs`) after the fetch, so the only conflicts are real
upstream behaviour changes, not brand churn.

## CI guard

`.github/workflows/branding-guard.yml` runs `--audit` on every push and PR. It
fails if any `superhive` token reappears in a tracked file. If upstream adds a
new name form the map does not catch, add a rule in `COMMON.room` there.

## What is intentionally not rebranded

- `LICENSE` body (AGPL-3.0 requires preserving the full text and notices). The
  LICENSE files are the unmodified AGPL-3.0 text and name no copyright holder:
  they carry only the FSF template's `<year> <name of author>` placeholder, so
  there is no holder line to preserve or rewrite. The fork's copyright is stated
  in the README attribution prose instead; the license terms are unchanged.
- Third-party dependency names and their licenses.

## Compatibility note

This fork made a hard cut from the upstream names:

- Package scope is `@styxroom/*`; the CLI package directory is `packages/styxroom`.
- The CLI ships `styxroom`, `styx`, `styx-agent`, `styx-echo-agent` — the
  `superhive` / `hive` command aliases are gone.
- State lives in `~/.styxroom` (not `~/.superhive`); env vars are `STYXROOM_*`
  (not `SUPERHIVE_*`); there is no legacy-path fallback.

Anyone moving from upstream must re-join rooms and re-point agents at the new
`styx` commands.
