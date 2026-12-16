// Point the commands at a direct (unpooled) Postgres endpoint. Keep database
// credentials out of argv and use a different, empty database for restoration.
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, openSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

function connection(variable) {
  let url
  try {
    url = new URL(process.env[variable])
  } catch {
    throw new Error(`Set ${variable} to a direct Postgres URL.`)
  }
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.username ||
    !url.hostname ||
    !url.pathname.slice(1) ||
    url.hostname.includes('-pooler.')
  ) {
    throw new Error(`Use a direct database URL with a username and database in ${variable}.`)
  }
  const database = decodeURIComponent(url.pathname.slice(1))
  if (database.includes('=') || database.includes('://')) throw new Error('Invalid database name.')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const local = ['localhost', '127.0.0.1', '::1'].includes(host)
  const tls = url.searchParams.get('sslmode') || (local ? 'prefer' : 'require')
  if (!local && !['require', 'verify-ca', 'verify-full'].includes(tls)) {
    throw new Error('Remote backup and restore require TLS.')
  }
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: process.env.HOME,
    PGHOST: host,
    PGUSER: decodeURIComponent(url.username),
    PGPORT: url.port || '5432',
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: database,
    PGSSLMODE: tls,
    PGCHANNELBINDING: url.searchParams.get('channel_binding') || 'prefer',
    PGSSLROOTCERT: process.env.PGSSLROOTCERT,
    PGCONNECT_TIMEOUT: '20',
  }
}

function run(env, program, args, stdout = 'pipe') {
  const result = spawnSync(program, ['--no-password', ...args], {
    windowsHide: true,
    env,
    stdio: ['ignore', stdout, 'pipe'],
    encoding: 'utf8',
  })
  if (result.error?.code === 'ENOENT')
    throw new Error(`Install PostgreSQL client tools. Missing ${program}.`)
  if (result.error || result.status !== 0) {
    throw new Error(
      `${program} failed. Check connectivity, privileges, PostgreSQL client version and archive integrity.`,
    )
  }
  return result.stdout?.trim()
}

function main() {
  const [mode, filename, ...extra] = process.argv.slice(2)
  if (!['backup', 'restore'].includes(mode) || !filename?.endsWith('.dump') || extra.length) {
    throw new Error('Usage: npm run backup -- file.dump   OR   npm run restore -- file.dump')
  }
  const path = resolve(filename)
  if (mode === 'backup') {
    if (existsSync('.env')) process.loadEnvFile()
    const env = connection(process.env.BACKUP_DATABASE_URL ? 'BACKUP_DATABASE_URL' : 'DATABASE_URL')
    // O_EXCL avoids replacing an existing archive. A failed export stays visibly incomplete.
    const fd = openSync(path, 'wx', 0o600)
    try {
      run(env, 'pg_dump', ['--format=custom', '--no-owner', '--no-privileges'], fd)
    } catch (error) {
      console.error('Do not use the incomplete dump. Retry with a new filename.')
      throw error
    } finally {
      closeSync(fd)
    }
    console.log('Backup complete. Store this archive securely, separately from ENCRYPTION_KEY.')
    return
  }
  const env = connection('RESTORE_DATABASE_URL')
  if (!statSync(path).isFile()) throw new Error('Expected a regular PostgreSQL custom archive.')
  const empty = run(env, 'psql', [
    '-X',
    '-A',
    '-t',
    '--set=ON_ERROR_STOP=1',
    '-c',
    `SELECT NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
         AND relkind IN ('r','p','v','m','S','f')
    )`,
  ])
  if (empty !== 't') throw new Error('Restore requires an empty, isolated target database.')
  run(env, 'pg_restore', [
    '--format=custom',
    '--no-owner',
    '--no-privileges',
    '--single-transaction',
    '--exit-on-error',
    '--dbname',
    env.PGDATABASE,
    path,
  ])
  console.log('Restore complete. Verify the restored database before switching the app to it.')
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
