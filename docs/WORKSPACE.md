# Workspace: two repositories, one contract

pi-agile and the Taskflow fork are **two repositories**, on purpose. This file says who owns what,
which copy is authoritative, and what must never be edited by hand.

## The two repositories

| Repository | Path | Remote | Role |
|---|---|---|---|
| **pi-agile** | `D:\Documents\Repositories\pi-agile` | `origin` = `fan92rus/pi-agile` | the product: the campaign engine, `agile_run`, the release gate |
| **taskflow** (fork) | `D:\Documents\Repositories\taskflow` | `fork` = `fan92rus/taskflow`, `origin` = `heggria/taskflow` (upstream) | the runtime pi-agile drives: `pi-taskflow`, `taskflow-core`, `taskflow-mcp-core` |

The fork is a **pnpm monorepo**; pi-agile is a plain npm project. Different toolchains, different
cadence — that is the reason they were not merged into one folder with a subtree. Upstream tracking
stays simple, and the dependency between them is a normal package boundary instead of a shared tree.

**Which remote to push the fork to:** `fork`. `origin` is somebody else's repository. A fork branch
being ahead of `origin` is normal and is not "unpushed work"; only `fork/main` matters.

## The contract

pi-agile imports **`pi-taskflow/host`** and calls `host.launch()` (detached campaigns). That is the
whole interface: host API in, nothing else shared.

```
pi-agile  ──imports──▶  pi-taskflow/host  ──▶  taskflow-core (runner, detached runner)
   │                          │
   └── bundling: vendor/*.tgz ┘
```

## Where each copy lives (and who owns it)

| Copy | Path | Authoritative? | How it gets there |
|---|---|---|---|
| dev fork working tree | `D:\Documents\Repositories\taskflow` | ✅ source of truth | edit here |
| vendored tarballs | `pi-agile/vendor/*.tgz` | ✅ what pi-agile ships | `npm run vendor` |
| dev `node_modules` | `pi-agile/node_modules` | derived | `npm install` |
| live pi-agile | `~/.pi/agent/git/github.com/fan92rus/pi-agile` | ❌ derived | `release.ps1 -Sync` (git pull) |
| live skill | `~/.agents/skills/agile-solve` | ❌ derived | `release.ps1 -Sync` (mirror) |
| managed assets | `pi-agile/.pi/taskflows/tf` | ❌ derived | `release.ps1 -Sync` (mirror) |
| Pi's taskflow package | **local source** in `settings.json` → `…\taskflow\packages\pi-taskflow` | derived (built from the fork) | build the fork |

**Never hand-edit a derived copy.** Edits made in the live install or the skill copy are drift, and
the release gate reports them (layer 4). Fix the source and re-sync.

## Why Taskflow is a local source, not `npm:pi-taskflow`

`~/.pi/agent/npm/package-lock.json` used to resolve `pi-taskflow` from the registry. Registry `1.0.0`
was published **2026-10-10** and its `dist/host.js` has **no `launch()`** — the method pi-agile
requires. `npm install` in that directory would have replaced the fork build with it and broken
`agile_run` with *"Installed pi-taskflow does not expose launch()"*.

So Pi is configured with a **local path source**:

```json
"packages": [ "D:\\Documents\\Repositories\\taskflow\\packages\\pi-taskflow" ]
```

Pi loads it from the fork's build directory directly — nothing to fall out of sync, and no registry
version can shadow it. The trade-off, stated plainly: this path exists on **this machine**. On
another machine (or a solve container) set the same local source to that machine's fork path, or
publish the fork packages under a scope and switch the source to `npm:@scope/pi-taskflow`.

Do **not** add `npm:pi-taskflow` back alongside it: two sources that register the same tools make Pi
report a `Tool "taskflow" conflicts with …` diagnostic, and which definition wins follows package
load order rather than anything you control. One source, and it is the fork.

## Why pi-agile vendors the fork instead of depending on the registry

Pi loads packages with **separate module roots** (`docs/packages.md`), so `import("pi-taskflow/host")`
inside the plugin resolves from **pi-agile's own `node_modules`** — not from the Pi settings source.
A plain `"pi-taskflow": "^1.0.0"` therefore installs registry `1.0.0` (no `launch()`) and the release
tarball carries no Taskflow code at all.

The documented shape for a pi package that ships resources is `dependencies` **+**
`bundledDependencies`. A `file:` **symlink** to the fork does not work: npm then packs the whole
external tree as `../` paths (measured: 1029 stray files). Tarballs do work — npm installs real
directories, and only the package's own files are bundled.

```jsonc
// pi-agile/package.json
"dependencies": {
  "pi-taskflow":      "file:vendor/pi-taskflow-1.0.0.tgz",
  "taskflow-core":    "file:vendor/taskflow-core-1.0.0.tgz",
  "taskflow-mcp-core":"file:vendor/taskflow-mcp-core-1.0.0.tgz"
},
"bundledDependencies": ["pi-taskflow"]
```

`vendor/` is committed (≈1.1 MB) so a fresh clone and `pi install` work without the fork present.

## The loop you actually run

```
edit the fork  →  build the fork  →  npm run vendor  →  npm install  →  npm test  →  .\release.ps1 -Sync
```

`release.ps1` refuses to go green while `vendor/` is stale, so the second step cannot be forgotten.
`npm run vendor` itself refuses to run against a `dist` that was not rebuilt: it compares
`taskflow-core`'s `build-info.json` stamp with the fork's `HEAD` by content, and stops — naming the
drifting paths — only when the range between them changes something the build consumes; a
bookkeeping-only range (e.g. `.beads/` state) passes. A forgotten rebuild therefore cannot reach a
release.
