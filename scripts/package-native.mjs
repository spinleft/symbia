// Build against one explicit HTTPS service in a fresh tree. Keep the working
// copy configured for the developer's loopback server and hot reload.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addAndroidCookieFlush } from './android-cookie-flush.mjs'

const root = fileURLToPath(new URL('../',import.meta.url))
const [target,option] = process.argv.slice(2)
if (!['windows','android'].includes(target) || (option && option!=='--check') || process.argv.length>4) {
  throw Error('Usage: node scripts/package-native.mjs windows|android [--check]')
}
const check = option==='--check'
const origin=check ? 'https://symbia.invalid' : process.env.SITE_URL
if (!origin || !URL.canParse(origin)) throw Error('Set SITE_URL to the public HTTPS origin of the Symbia service.')
const site = new URL(origin)
if (site.protocol!=='https:' || site.username || site.password || site.href!==site.origin+'/' ||
    /^(?:localhost|127\..*|0\.0\.0\.0|\[::1\])$/.test(site.hostname)) {
  throw Error('SITE_URL must be the public HTTPS origin of the Symbia service.')
}
const flags=[]
if (target==='android' && !check) {
  const { NSH_KEYSTORE, NSH_KEY_ALIAS, NSH_KEYSTORE_PASSWORD } = process.env
  if (!NSH_KEYSTORE || !NSH_KEY_ALIAS || !NSH_KEYSTORE_PASSWORD) {
    throw Error('Provide NSH_KEYSTORE, NSH_KEY_ALIAS and NSH_KEYSTORE_PASSWORD for an Android release.')
  }
  flags.push('--keystore',resolve(NSH_KEYSTORE),'--key-alias',NSH_KEY_ALIAS)
}
const local=join(root,'.data/nsh-sdk/nsh/bin/nsh.exe')
const nsh=process.env.NSH_CLI || (process.platform==='win32' && existsSync(local) ? local : 'nsh')
const packages=join(root,'target/packages')
mkdirSync(packages,{recursive:true})
const base=realpathSync(packages)
const stage=mkdtempSync(join(base,'nsh-build-'))
try {
  const app=join(stage,'symbia')
  cpSync(join(root,'apps/symbia'),app,{recursive:true,filter:path=>
    !['.nsh','target','node_modules'].includes(basename(path)) && !/\.test\.tsx?$/.test(path)})
  const config=join(app,'nsh.json')
  const manifest=JSON.parse(readFileSync(config,'utf8'))
  for (const key of ['network','webview']) {
    const hosts=manifest.capabilities[key].hosts
    if (!hosts.includes('127.0.0.1')) throw Error('Unexpected NSH capability manifest')
    manifest.capabilities[key].hosts=hosts.map(host=>host==='127.0.0.1' ? site.hostname : host)
  }
  writeFileSync(config,JSON.stringify(manifest))
  if (target==='android') addAndroidCookieFlush(app)
  const deployment=join(app,'deployment.ts')
  if (!existsSync(deployment)) throw Error('Missing native deployment settings')
  writeFileSync(deployment,'export const nativeOrigin = '+JSON.stringify(site.origin)+'\n')
  const destination=check ? join(stage,'check') : join(base,target)
  const result=spawnSync(nsh,['package','--offline','--target',target,'--icon',join(app,'icons/mark.svg'),
    ...flags,'-o',destination,app],{stdio:'inherit'})
  if (result.error) throw result.error
  if (result.status!==0) throw Error('NSH package failed')
  const output=join(destination,manifest.name+(target==='windows' ? '.zip' : '.apk'))
  if (!existsSync(output)) throw Error('NSH did not produce '+output)
  console.log(check ? 'Verified '+target+' packaging.' : 'Created '+output+' for '+site.origin)
} finally {
  if (dirname(realpathSync(stage))===base && basename(stage).startsWith('nsh-build-')) {
    rmSync(stage,{recursive:true,force:true})
  }
}
