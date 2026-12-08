# Version drift analysis — taskflow build-info `388436e` vs `628d3de`

Issue: pi-agile-taskflow-version-drift-x4dp. Date of this run: worker re-verification (all probes and gate below were re-executed fresh in the worker session).

## Verdict

**`388436e` is harmless stale host metadata.** Every on-disk install is consistent at commit
`628d3de44af3ae1d2b2d19ce24a6d02d18f37172` (schemaVersion 1, buildTime 1796760769000 =
2026-12-08T20:12:49.000Z). The only remaining carrier of the stale `388436e` is in-memory state
in a Pi session started before the fork dist rebuild. Repair action: **restart the reporting
session**; `taskflow action=version` will then report `628d3de`.

## Which install is loaded

`C:/Users/user/.pi/agent/settings.json` line 24 lists the fork working tree in the packages
list: `D:\Documents\Repositories\taskflow\packages\pi-taskflow`. There is **no `npm:pi-taskflow`
entry** (grep for "taskflow" in settings.json matches only line 24 and the line-66 `"taskflow"`
config block). The live Pi therefore loads taskflow from the fork working tree, not from an
npm-installed package.

Fresh runtime probes (re-run in this worker session, 60 s timeout each):

| Probe | Working dir | Result |
|---|---|---|
| `node -e 'import("taskflow-core").then(m=>console.log(JSON.stringify(m.getBuildInfo())))'` | `D:/Documents/Repositories/taskflow` | `gitCommit 628d3de44af3ae1d2b2d19ce24a6d02d18f37172`, `schemaVersion 1`, `buildTime 1796760769000` |
| same command | `D:/Documents/Repositories/pi-agile` | identical output |

Both allowlisted on-disk stamps read in this session:

- `D:/Documents/Repositories/pi-agile/node_modules/taskflow-core/dist/build-info.json` → `{gitCommit: 628d3de44af..., buildTime: 1796760769000}`
- `C:/Users/user/.pi/agent/git/github.com/fan92rus/pi-agile/node_modules/taskflow-core/dist/build-info.json` → same content

All carriers agree; schemaVersion is 1 everywhere.

## Source of `388436e`

build-info stamps the HEAD committer time at build. Verified with `git show -s --format='%H %ci %cI'`:

- `388436e61853ceec00c4a8e4027ba8d1e3e04d0b` — committer `2026-12-05 12:58:07 +0700` = `2026-12-05T05:58:07Z` — exactly the stale "built" timestamp observed in the reporting session.
- `628d3de44af3ae1d2b2d19ce24a6d02d18f37172` — committer `2026-12-09 03:12:49 +0700` = `2026-12-08T20:12:49Z` = buildTime `1796760769000` (ISO conversion verified via node `new Date(...).toISOString()`).

So the stale string came from a fork `dist` built when HEAD was `388436e`. Ancestry verified:
`git merge-base --is-ancestor 388436e 628d3de` succeeds; `rev-list --count 388436e..628d3de` = 4
(`388436e` is 4 commits behind HEAD). After the rebuild, the only carrier left is the in-memory
state of a session started before it.

## Carriers of the build stamp (completeness)

| Carrier | Content | Notes |
|---|---|---|
| fork working tree `dist` (loaded install) | `628d3de` | probed via runtime import, table above |
| `pi-agile/node_modules/taskflow-core` | `628d3de` | build-info.json re-read this session |
| `~/.pi/agent/git/.../node_modules/taskflow-core` | `628d3de` | build-info.json re-read this session |
| `vendor/taskflow-core-1.0.0.tgz` | `628d3de` (`tar -xzOf ... package/dist/build-info.json`) | third on-disk carrier, verified |
| `vendor/pi-taskflow-1.0.0.tgz` | no build-info.json | expected — the stamp lives in taskflow-core (`stamp-build-info.mjs:21-23`) |
| in-memory session state | `388436e` | only carrier of the stale value; cleared by session restart |

## Missing `pi-taskflow/dist/build-info.json`

`node_modules/pi-taskflow/dist/build-info.json` is **missing in both installs** (checked via
`fs.existsSync` — false for `D:/...` and `C:/Users/user/.pi/agent/git/...` copies). This is
expected, not drift: `getBuildInfo` lives in `taskflow-core`, and the stamp is written by
`stamp-build-info.mjs` into the taskflow-core package only. Consistent with
`node_modules/pi-taskflow/package.json:42` (`files: [dist, skills]`) and `:59`
(`taskflow-core: 1.0.0`) vs fork `package.json:63` (`workspace:*`).

## Risk for attach–retry–render

Corrected statement (reviewer minor — the earlier claim "launch never consumes build info" is
inaccurate and is not repeated here):

- `launch()` **does** consume build info: `host.ts:271` launch → `host.ts:281` `makeRunState` →
  `host.ts:154` `const { packageVersion, gitCommit, schemaVersion } = getBuildInfo();`, stamped
  into every new RunState at `host.ts:159`.
- `attach()` (`host.ts:383-397`) does **not** consume build info.
- All consumers are provenance-only metadata; **no code branches on `gitCommit`**. The consumers
  are: display at `index.ts:1056` (tool `action=version`) and `index.ts:1897` (`/tf version`),
  RunState stamps at `host.ts:159` and `taskflow-core/src/resume.ts:269` (call site
  `resume.ts:246`), and the hook payload at `taskflow-core/src/hooks.ts:88` (fallback path
  `hooks.ts:98`).

Therefore a stale in-memory stamp can at most make `action=version` / `/tf version` output and
RunState/hook metadata misleading. It cannot change attach, retry, or render behavior. Risk:
cosmetic/diagnostic only.

## Repair path (not needed now)

If drift recurs: fork rebuild → `npm run vendor` → `npm install` → `.\release.ps1 -Sync -SkipTests`.
Never hand-edit derived copies (`~/.pi/agent/git/...`, `~/.agents/skills/agile-solve`,
`.pi/taskflows/tf`). Release-gate anchors: `scripts/release-check.mjs:44` (live install path),
`:152` (`syncCopies`), `:164` (npm-install-after-pull note), `:198` (layer 4 copies),
`:259`/`:265` (layer 7 vendor freshness via `vendor-taskflow.mjs --check`).

## Gate numbers (worker's own run)

`npm run test:unit > D:/tmp/tf-version-drift-unit.log 2>&1` (600 s timeout), this session:

- exit=0
- `# tests 675`, `# pass 675`, `# fail 0`, `# cancelled 0`, `# skipped 0`, `# todo 0`
- `duration_ms 136019.6795` (~136 s)

Cross-reference: planner run 675/675/0 at duration_ms 140245.9055; reviewer re-run 675/675/0 at
duration_ms 137225.0532. Counts match exactly across all three runs; duration variance is
scheduling noise.

## Scope gaps (declared, not blockers)

- `taskflow-core` sources (`getBuildInfo` impl; runner/render/host usage) and the fork's
  `packages/taskflow-core/dist/build-info.json` are outside the hard allowlist. The risk
  assessment rests on the allowlisted entry point (`src/index.ts`), runtime probes, and
  schemaVersion consistency (=1 everywhere). Anchors in `host.ts`, `resume.ts`, `hooks.ts` were
  re-verified by direct read/grep this session.
- `node_modules/pi-taskflow/dist/build-info.json` existence was checked via `fs.existsSync`
  because the issue explicitly names that path; missing in both installs — expected.

## Conclusion

No file drift on disk. `388436e` is stale in-memory metadata in one session; restart that
session and the reported version becomes `628d3de44af3ae1d2b2d19ce24a6d02d18f37172`.