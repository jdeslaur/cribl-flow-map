#!/usr/bin/env node
/**
 * Build a Cribl Apps (Preview) bundle (.tgz):
 *   <name>-<version>.tgz
 *     ├── manifest.yml
 *     ├── package.json
 *     ├── proxies.yml
 *     └── static/        (Vite dist/)
 *
 * Usage:
 *   npm run package                  bump the patch version (the Cribl scaffold's default)
 *   npm run package -- --minor       bump the minor version
 *   npm run package -- --major       bump the major version
 *   npm run package -- --version x.y.z
 *   npm run package -- --no-bump     repackage the current version, for a rebuild
 *
 * The version is bumped because Cribl compares it on **Upgrade**: shipping two archives with the
 * same version leaves an administrator unable to tell them apart, and the upgrade may be refused.
 * package.json and manifest.yml are written together — manifest.yml is the one Cribl displays and
 * compares, so a drift between them is worse than no bump at all.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'
import yaml from 'yaml'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(__dirname, '..')
const staging = path.join(root, '.pack-staging')

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true })
  fs.cpSync(src, dest, { recursive: true })
}

const pkgPath = path.join(root, 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
const manifestPathEarly = path.join(root, 'manifest.yml')

/**
 * Decide the version for this build.
 *
 * Precedence, highest first: `--version` (exact override) > `--no-bump` (freeze) >
 * `--major` > `--minor` > default (patch). Only one flag is ever acted on even if several are
 * passed — e.g. `--major --minor` bumps major only — so a build is never ambiguous about which
 * part moved.
 *
 * `current` must already be valid semver (`package.json` is this script's own source of truth,
 * written by npm/this script, so a malformed value there means something else broke upstream).
 * Failing loudly here is deliberate: silently coercing "0.2" to "0.2.0" would hide that corruption
 * instead of surfacing it.
 */
function bumpVersion(current, argv) {
  const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/

  if (argv.includes('--version')) {
    const next = argv[argv.indexOf('--version') + 1]
    if (!next || !SEMVER.test(next)) {
      console.error(`--version requires a semver value like 1.2.3, got: ${next ?? '(none)'}`)
      process.exit(1)
    }
    return next
  }

  if (argv.includes('--no-bump')) return current

  const m = SEMVER.exec(current)
  if (!m) {
    console.error(`package.json version "${current}" is not valid semver (expected x.y.z).`)
    process.exit(1)
  }
  const [major, minor, patch] = m.slice(1).map(Number)

  if (argv.includes('--major')) return `${major + 1}.0.0`
  if (argv.includes('--minor')) return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

const previousVersion = pkg.version
const nextVersion = bumpVersion(previousVersion, process.argv.slice(2))

if (nextVersion !== previousVersion) {
  pkg.version = nextVersion
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)

  const manifestText = fs.readFileSync(manifestPathEarly, 'utf8')
  if (!/^version:\s*\S+/m.test(manifestText)) {
    console.error('manifest.yml has no `version:` line to update.')
    process.exit(1)
  }
  fs.writeFileSync(
    manifestPathEarly,
    manifestText.replace(/^version:\s*\S+/m, `version: ${nextVersion}`),
    'utf8',
  )
  console.log(`Version ${previousVersion} → ${nextVersion}  (package.json + manifest.yml)`)
} else {
  console.log(`Version ${previousVersion} (not bumped)`)
}

console.log('Building App…')
execSync('npm run build', { cwd: root, stdio: 'inherit' })

const dist = path.join(root, 'dist')
if (!fs.existsSync(dist)) {
  console.error('Missing dist/ after build.')
  process.exit(1)
}

fs.rmSync(staging, { recursive: true, force: true })
fs.mkdirSync(staging, { recursive: true })

copyDir(dist, path.join(staging, 'static'))

const manifestPath = path.join(root, 'manifest.yml')
if (fs.existsSync(manifestPath)) {
  fs.copyFileSync(manifestPath, path.join(staging, 'manifest.yml'))
}

const proxiesPath = path.join(root, 'proxies.yml')
if (fs.existsSync(proxiesPath)) {
  fs.copyFileSync(proxiesPath, path.join(staging, 'proxies.yml'))
} else {
  fs.writeFileSync(path.join(staging, 'proxies.yml'), '{}\n', 'utf8')
}

const packMeta = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description || 'Cribl App — Sources, Pipelines and Destinations as one draggable flow graph',
}
fs.writeFileSync(path.join(staging, 'package.json'), `${JSON.stringify(packMeta, null, 2)}\n`)

const outName = `${pkg.name}-${pkg.version}.tgz`
const outPath = path.join(root, outName)
try {
  fs.unlinkSync(outPath)
} catch {
  /* none */
}

execSync(`tar -czf "${outPath}" manifest.yml package.json proxies.yml static`, {
  cwd: staging,
  stdio: 'inherit',
})

fs.rmSync(staging, { recursive: true, force: true })

const manifest = yaml.parse(fs.readFileSync(manifestPath, 'utf8'))
console.log(`\nApp bundle ready: ${outPath}`)
console.log(`App ID: ${manifest?.id ?? pkg.name}`)
console.log('Import via Apps > Add App > Import from File in Cribl.Cloud.')
