# Offline language package

The extension installs `@lumoralingo/language-core` from a checksum-named
`vendor/*.tgz`. The archive and lockfile are committed here. Building and
running the extension never requires the main checkout, a registry release
of language-core, or a runtime rules download.

## Refresh the pin

1. Install both workspaces' dependencies. Keep the two checkouts side by
   side or set `LUMORALINGO_EXTENSION_DIR` to this extension checkout.
2. In the main repository run `pnpm language:sync-extension`. It checks the
   generated production rules, builds a clean package from working sources,
   repins changed files with a new SHA-256 filename, updates the lockfile
   offline and runs the focused extension tests. A new filename prevents
   pnpm from reusing stale bytes at the same package version.
3. Review the diff in this repository. Commit the new archive, deletion of
   the previous archive, `package.json` and `pnpm-lock.yaml` together.
   If the contents already match, no new pin is needed.
4. Stage the main changes. From the main checkout run
   `pnpm language:check-extension` before committing. It compares the
   staged build to **this checkout's HEAD**, including the archive contents,
   dependency path and lockfile SHA-512. Staging the extension is not enough.

The extension and language-core have independent version numbers. Follow
[release checks](../docs/playbook/post-change-verification.md#release-checks)
before handing off an extension ZIP.
