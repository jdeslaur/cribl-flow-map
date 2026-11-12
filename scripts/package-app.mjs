#!/usr/bin/env node
/**
 * Build a Cribl Apps (Preview) bundle (.tgz):
 *   <name>-<version>.tgz
 *     ├── manifest.yml
 *     ├── package.json
 *     ├── proxies.yml
 *     └── static/        (Vite dist/)
 *
 * Usage: npm run package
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
