# Offline language package

The extension is a standalone pnpm workspace. Its only dependency on LumoraLingo's language
implementation is the local `@lumoralingo/language-core` tarball pinned in `package.json`
and `pnpm-lock.yaml`. Building, installing and running the extension does not require a
sibling checkout. Do not resolve this package from a workspace link or download rules at runtime.

## Update the pin

Start with a candidate whose generated rules, contract validators, type declarations and
fixtures are current. Use production language settings, not multilingual test tables. If the
candidate workspace is read-only, the following Bash commands build a fresh copy using the
extension's installed build tools. Run them from this repository root with `CORE` set to
the absolute path of the candidate's `packages/language-core` directory:

```bash
mkdir -p .tmp vendor
stage=$(mktemp -d .tmp/language-core.XXXXXX)
cp -R "$CORE"/{src,fixtures,package.json,tsconfig.json,build.mjs} "$stage/"
pnpm exec tsc -p "$stage/tsconfig.json"
(cd "$stage" && node build.mjs)
dest=$(node -p 'require("node:path").resolve("vendor")')
pnpm --dir "$stage" --config.ignore-scripts=true pack --pack-destination "$dest"
version=$(node -p "require('./$stage/package.json').version")
base="vendor/lumoralingo-language-core-$version"
digest=$(sha256sum "$base.tgz" | cut -c1-64)
mv "$base.tgz" "$base-${digest:0:12}.tgz"
printf '%s  %s\n' "$digest" "$base-${digest:0:12}.tgz"
```

The explicit build replaces the package's prepack hook in the staging copy. Use a different
filename for changed bytes, even at the same package version: otherwise pnpm may reuse an
older installation. Change the dependency to the new `file:vendor/…tgz` path and run:

```bash
pnpm install --lockfile-only --no-frozen-lockfile
pnpm install --frozen-lockfile --offline
diff -qr "$stage/dist" node_modules/@lumoralingo/language-core/dist
diff -qr "$stage/fixtures" node_modules/@lumoralingo/language-core/fixtures
pnpm verify
pnpm security:audit
pnpm package:extension
```

Offline installation requires an already populated pnpm store for the other dependencies.
Check the new SHA-512 integrity entry in the lockfile, and retain only the referenced tarball.
Record the full SHA-256, rule version and source digest with the candidate. Rerun the update
if the producer changes the generated modules or fixtures. Tests consume the fixture export;
the browser bundle must not include it.
