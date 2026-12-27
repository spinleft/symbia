// Local sources only. Build the AAR inside the staging tree, never in the
// checked-in app. NSH merges its provider and dexes classes.jar at package time.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('./android-cookie-flush/', import.meta.url))
const library = 'android/libs/symbia-cookie-flush.aar'

function run(tool, args) {
  const name = process.platform === 'win32' ? tool + '.exe' : tool
  const command = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', name) : name
  const result = spawnSync(command, args, {stdio: 'inherit'})
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(tool + ' failed building the Android cookie library')
}

export function addAndroidCookieFlush(appDir) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
  const platform = sdk && join(sdk, 'platforms/android-36/android.jar')
  if (!platform || !existsSync(platform)) {
    throw Error('Set ANDROID_HOME to an Android SDK with platforms;android-36 installed.')
  }
  const app = realpathSync(appDir)
  const config = join(app, 'nsh.json')
  const manifest = JSON.parse(readFileSync(config, 'utf8'))
  const output = join(app, library)
  const work = mkdtempSync(join(app, '.cookie-flush-'))
  try {
    const classes = join(work, 'classes')
    mkdirSync(classes)
    run('javac', ['--release', '11', '-encoding', 'UTF-8', '-classpath', platform,
      '-d', classes, join(source, 'CookieFlushProvider.java')])
    run('jar', ['-cMf', join(work, 'classes.jar'), '-C', classes, '.'])
    mkdirSync(dirname(output), {recursive: true})
    run('jar', ['-cMf', output, '-C', source, 'AndroidManifest.xml', '-C', work, 'classes.jar'])
    manifest.android ??= {}
    const libraries = manifest.android.libraries ??= []
    if (!libraries.includes(library)) libraries.push(library)
    writeFileSync(config, JSON.stringify(manifest))
    return output
  } finally {
    if (dirname(realpathSync(work)) === app && basename(work).startsWith('.cookie-flush-')) {
      rmSync(work, {recursive: true, force: true})
    }
  }
}
