# Dependency overrides

`package.json` `overrides` are used only where no upstream release fixes a
high or critical advisory reported by `scripts/check-dependency-audit.mjs`.
Each entry is recorded here with its reason and exit condition.

## tar ^8.1.7

- Consumers: `app-builder-lib` (electron-builder 26.18.1, `tar ^7.5.7`) and
  `node-gyp` 12.4.0 under `@electron/rebuild` 4.2.1 (`tar ^7.5.4`).
- Reason: every tar 7.x release is in the affected range of several high
  severity advisories (fixed in 8.0.x and later). The latest electron-builder
  and @electron/rebuild releases still depend on tar 7.
- Scope: build tooling only (dev dependencies). The packaged app does not ship tar.
- Exit: remove the override once electron-builder and node-gyp depend on
  tar 8 or later (node-gyp 13 already does).

## Not overridden

`cross-spawn` and `ws` were fixed by refreshing the lockfile inside their
existing semver ranges, and `electron-builder` by raising the direct
dependency to `^26.18.1`. Moderate advisories in `glob`, `minimatch` and
`@electron/asar` (via electron-builder) have no upstream fix and are below the
script's failure threshold, so they are left alone.
