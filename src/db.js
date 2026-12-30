// Tables, created on first use. Action reads and writes the same ones for its approval screen.
const SQL = [
  `CREATE TABLE IF NOT EXISTS captures (
    id TEXT PRIMARY KEY, token_hash TEXT NOT NULL,
    -- uploading → needs_info → in_review → queued → processing → final_check → published
    -- or: rejected, failed, withdrawn
    status TEXT NOT NULL DEFAULT 'uploading',
    mode TEXT NOT NULL DEFAULT 'files',            -- files | feed
    title TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL DEFAULT '',              -- never public
    consent_version TEXT, consent_at INTEGER,
    private_place INTEGER NOT NULL DEFAULT 0,      -- 1: public position is rounded to about 100 m
    given TEXT NOT NULL DEFAULT '{}', answers TEXT NOT NULL DEFAULT '{}', issues TEXT NOT NULL DEFAULT '[]',
    lat REAL, lng REAL, located_by TEXT, lg_id TEXT, taken_at INTEGER, taken_by TEXT,
    sources TEXT NOT NULL DEFAULT '[]', place_id TEXT, device_id TEXT,
    reviewer TEXT, review_note TEXT NOT NULL DEFAULT '', ip_hash TEXT,
    created_at INTEGER NOT NULL, submitted_at INTEGER, published_at INTEGER, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS captures_status ON captures (status, updated_at)`,
  `CREATE INDEX IF NOT EXISTS captures_place ON captures (place_id, taken_at)`,
  `CREATE INDEX IF NOT EXISTS captures_ip ON captures (ip_hash, created_at)`,
  `CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY, capture_id TEXT NOT NULL, key TEXT NOT NULL, upload_id TEXT,
    name TEXT NOT NULL, size INTEGER NOT NULL, kind TEXT, source TEXT,
    lat REAL, lng REAL, taken_at INTEGER, meta TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'uploading',      -- uploading | ok | held (camera still waiting for review) | excluded
    created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS files_capture ON files (capture_id, taken_at)`,
  `CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, capture_id TEXT NOT NULL, recipe TEXT NOT NULL,   -- splat | pointcloud | frames
    status TEXT NOT NULL DEFAULT 'waiting',        -- waiting | running | done | failed
    attempts INTEGER NOT NULL DEFAULT 0, worker TEXT, step TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '',
    output_key TEXT, output_upload TEXT, output_size INTEGER, stats TEXT NOT NULL DEFAULT '{}',
    beat_at INTEGER, created_at INTEGER NOT NULL, done_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status, created_at)`,
  `CREATE INDEX IF NOT EXISTS jobs_capture ON jobs (capture_id)`,
  `CREATE TABLE IF NOT EXISTS readings (
    capture_id TEXT NOT NULL, metric TEXT NOT NULL, at INTEGER NOT NULL, value REAL NOT NULL, unit TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (capture_id, metric, at)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS places (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, lg_id TEXT,
    private_place INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY, key_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,  -- sensor | cctv
    name TEXT NOT NULL, owner TEXT NOT NULL, capture_id TEXT NOT NULL, last_seen INTEGER, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, capture_id TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS events_capture ON events (capture_id, at)`,
];
let ready = null;
// Added after the first version, on first use, so an update needs no migration.
async function build(env) {
  await env.DB.batch(SQL.map((s) => env.DB.prepare(s)));
  const have = (await env.DB.prepare(`SELECT name FROM pragma_table_info('captures')`).all()).results.map((c) => c.name);
  for (const c of ['what', // what it shows: place or tree. Empty until someone has said.
    'via', 'via_id', 'ref']) // for uploads another platform sent: its name, its connection in Tags, and its own number for this upload
    if (!have.includes(c)) await env.DB.prepare(`ALTER TABLE captures ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`).run().catch((e) => { if (!/duplicate column/i.test(e.message)) throw e; });
  await env.DB.batch([`CREATE UNIQUE INDEX IF NOT EXISTS captures_ref ON captures (via_id, ref) WHERE ref <> ''`, `CREATE INDEX IF NOT EXISTS captures_via ON captures (via_id, created_at) WHERE via_id <> ''`, `CREATE INDEX IF NOT EXISTS captures_out ON captures (updated_at, id) WHERE published_at IS NOT NULL`].map((s) => env.DB.prepare(s)));
}
export const ensureSchema = (env) => (ready ||= build(env).catch((e) => { ready = null; throw e; }));
export const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
