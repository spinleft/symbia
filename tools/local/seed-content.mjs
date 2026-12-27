// Emit PostgreSQL fixtures for the local integration database. The caller
// wraps this SQL and the social fixtures in one transaction. Requires Node 22+.
import {readFileSync, writeFileSync} from 'node:fs'
import {parseArgs} from 'node:util'

const {values: {output}} = parseArgs({options: {output: {type: 'string'}}})
const fixtures = new URL('./seed-content/', import.meta.url)
const {users,items,photos: images} = JSON.parse(readFileSync(new URL('posts.json', fixtures), 'utf8'))

function webp(name) {
  if (!/^[a-z-]+\.webp$/.test(name)) throw new Error('Invalid image name ' + name)
  const bytes = readFileSync(new URL(name, fixtures))
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('Expected a WebP image for ' + name)
  }
  return bytes.toString('base64')
}

const photos = images.map(({file,...photo}) => ({...photo, data: webp(file)}))

function rows(records) {
  const json = JSON.stringify(records).replaceAll('\\', '\\\\').replaceAll("'", "''")
  return `jsonb_to_recordset(E'${json}'::jsonb)`
}

const sql = `DO $guard$
BEGIN
  IF current_database() <> 'symbia_local_dev' THEN
    RAISE EXCEPTION 'Local content fixtures require symbia_local_dev';
  END IF;
END;
$guard$;

-- Leave user edits and roles intact when the server created the demo users.
INSERT INTO users(id, name, bio, role)
SELECT id, name, bio, role FROM ${rows(users)} AS u(id text, name text, bio text, role text)
ON CONFLICT (id) DO UPDATE SET bio = EXCLUDED.bio
WHERE NOT users.profile_edited AND users.bio = '';

-- Only attach images and create snapshots for newly inserted posts. Running
-- this again cannot undo a tester's edits or resurrect withdrawn content.
WITH created AS (
  INSERT INTO items(id, title, body, author, tags, created_at, updated_at)
  SELECT id, title, body, author, tags,
         now() - make_interval(mins => minutes), now() - make_interval(mins => minutes)
  FROM ${rows(items)} AS p(id text, title text, body text, author text, tags text[], minutes int)
  ON CONFLICT (id) DO NOTHING
  RETURNING id, version, title, body, conditions, status, author, created_at
), published AS (
  INSERT INTO revisions(item, version, title, body, conditions, status, actor, created_at, reason)
  SELECT id, version, title, body, conditions, status, author, created_at, '初次发布 / Published'
  FROM created
  RETURNING item
)
INSERT INTO item_images(id, item, position, caption, data)
SELECT gen_random_uuid()::text, img.item, img.position, img.caption, decode(img.data, 'base64')
FROM ${rows(photos)} AS img(item text, position int, caption text, data text)
JOIN published USING (item);
`

if (output) writeFileSync(output, sql)
else process.stdout.write(sql)
