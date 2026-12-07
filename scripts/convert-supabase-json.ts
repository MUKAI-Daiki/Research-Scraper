/**
 * Supabase (PostgreSQL) から手動エクスポートした JSON ファイル群を
 * Cloudflare D1 (SQLite) 投入用の SQL ファイル群へ変換するスクリプト。
 *
 * 実行例（Node.js 24+）:
 *   node scripts/convert-supabase-json.ts --input=./export --output=./export/sql
 *   node scripts/convert-supabase-json.ts --input=./export --output=./export/sql --only-domain=nua.ac.jp
 *   node scripts/convert-supabase-json.ts --input=./export --output=./export/sql --counts=./export/counts.json
 */
import fs from 'node:fs';
import path from 'node:path';

const TABLES = [
  'profiles',
  'searches',
  'scraped_items',
  'qualitative_codes',
  'item_codings',
  'api_usage_logs',
  'admin_labels',
  'admin_comments',
] as const;

type TableName = (typeof TABLES)[number];
type Row = Record<string, unknown>;

const MAX_FILE_BYTES = 450 * 1024; // 500 KB 未満（D1 1文 100 KB 上限にも余裕を持たせる）
const MAX_STATEMENTS_PER_FILE = 200;
const GEMINI_PURGE_PLACEHOLDER =
  '［旧Web検索（Gemini）の結果は、提供元の利用規約に基づき削除しました］';

function parseArgs(argv: string[]) {
  let inputDir = './export';
  let outputDir = './export/sql';
  let onlyDomain: string | null = null;
  let countsFile: string | null = null;

  for (const arg of argv) {
    if (arg.startsWith('--input=')) inputDir = arg.slice('--input='.length);
    else if (arg.startsWith('--output=')) outputDir = arg.slice('--output='.length);
    else if (arg.startsWith('--only-domain=')) onlyDomain = arg.slice('--only-domain='.length).trim().toLowerCase();
    else if (arg.startsWith('--counts=')) countsFile = arg.slice('--counts='.length);
  }
  return { inputDir, outputDir, onlyDomain, countsFile };
}

function sqlVal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = String(v);
  return `'${s.replace(/'/g, "''")}'`;
}

function toIso(v: unknown, requiredDefault?: string): string | null {
  if (v === null || v === undefined || v === '') return requiredDefault ?? null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid timestamp value: ${String(v)}`);
  }
  return d.toISOString();
}

function parsePgArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (!trimmed || trimmed === '{}') return [];
    if (trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
    }
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      const inner = trimmed.slice(1, -1);
      if (!inner) return [];
      return inner.split(',').map((s) => s.replace(/^"(.*)"$/, '$1').replace(/\\"/g, '"'));
    }
  }
  return [];
}

function parseJsonObject(v: unknown): Record<string, unknown> {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return v as Record<string, unknown>;
  }
  if (typeof v === 'string' && v.trim()) {
    const parsed = JSON.parse(v);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  }
  return {};
}

function isAllowedEmail(email: string, domain: string): boolean {
  const parts = email.trim().toLowerCase().split('@');
  return parts.length === 2 && parts[0].length > 0 && parts[1] === domain;
}

function extractRowsFromParsed(parsed: unknown, filePath: string): Row[] {
  if (Array.isArray(parsed)) {
    // `SELECT json_agg(...)` をそのまま保存した場合の単一セルラッパー展開
    if (parsed.length === 1 && parsed[0] && typeof parsed[0] === 'object') {
      const keys = Object.keys(parsed[0] as object);
      if (keys.length === 1 && (keys[0] === 'json_agg' || keys[0] === 'coalesce')) {
        const inner = (parsed[0] as Record<string, unknown>)[keys[0]];
        if (Array.isArray(inner)) return inner as Row[];
      }
    }
    return parsed as Row[];
  }
  if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>;
    if (Array.isArray(rec.rows)) return rec.rows as Row[];
    if (Array.isArray(rec.data)) return rec.data as Row[];
  }
  throw new Error(`Unsupported JSON structure in ${filePath}`);
}

function loadTableRows(inputDir: string, table: TableName): Row[] {
  if (!fs.existsSync(inputDir)) {
    throw new Error(`Input directory does not exist: ${inputDir}`);
  }
  const files = fs
    .readdirSync(inputDir)
    .filter((f) => f.endsWith('.json') && (f === `${table}.json` || f.startsWith(`${table}_`)))
    .sort();

  const byId = new Map<string, Row>();
  for (const file of files) {
    const fullPath = path.join(inputDir, file);
    const raw = fs.readFileSync(fullPath, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Invalid JSON in ${fullPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const rows = extractRowsFromParsed(parsed, fullPath);
    for (const row of rows) {
      const id = String(row.id ?? '');
      if (!id) throw new Error(`Missing id in ${fullPath}`);
      byId.set(id, row);
    }
  }
  return [...byId.values()];
}

function buildInsertStatement(table: TableName, row: Row): string {
  switch (table) {
    case 'profiles': {
      const createdAt = toIso(row.created_at, new Date().toISOString())!;
      const role = row.role === 'admin' ? 'admin' : 'user';
      return (
        `INSERT INTO profiles (id, google_sub, email, display_name, avatar_url, role, created_at, updated_at) VALUES (` +
        `${sqlVal(row.id)}, NULL, ${sqlVal(String(row.email ?? '').trim().toLowerCase())}, ` +
        `${sqlVal(row.display_name ?? '')}, ${sqlVal(row.avatar_url ?? '')}, ` +
        `${sqlVal(role)}, ${sqlVal(createdAt)}, ${sqlVal(createdAt)});`
      );
    }
    case 'searches': {
      const createdAt = toIso(row.created_at, new Date().toISOString())!;
      return (
        `INSERT INTO searches (id, user_id, query_and, query_or, query_not, selected_sources, total_results, created_at) VALUES (` +
        `${sqlVal(row.id)}, ${sqlVal(row.user_id)}, ` +
        `${sqlVal(JSON.stringify(parsePgArray(row.query_and)))}, ` +
        `${sqlVal(JSON.stringify(parsePgArray(row.query_or)))}, ` +
        `${sqlVal(JSON.stringify(parsePgArray(row.query_not)))}, ` +
        `${sqlVal(JSON.stringify(parsePgArray(row.selected_sources)))}, ` +
        `${Number(row.total_results ?? 0)}, ${sqlVal(createdAt)});`
      );
    }
    case 'scraped_items': {
      const createdAt = toIso(row.created_at, new Date().toISOString())!;
      const publishedAt = toIso(row.published_at);
      let contentRemovedAt = toIso(row.content_removed_at);
      const complianceCheckedAt = toIso(row.compliance_checked_at);

      let title = String(row.title ?? '');
      let content = String(row.content ?? '');
      let url = String(row.url ?? '');
      let authorName = String(row.author_name ?? '');
      let rawMeta = parseJsonObject(row.raw_metadata);

      // 安全策: 未削除の旧 Gemini 由来行があればここで本文等を消去する
      const metaSource = rawMeta.source;
      if (
        (metaSource === 'gemini_grounding' || metaSource === 'gemini_no_grounding') &&
        !contentRemovedAt
      ) {
        title = '';
        content = GEMINI_PURGE_PLACEHOLDER;
        url = '';
        authorName = '';
        rawMeta = { source: metaSource, removed: true, removed_reason: 'gemini_grounding_terms' };
        contentRemovedAt = new Date().toISOString();
      }

      const sourceType = row.source_type === 'x' ? 'twitter' : String(row.source_type ?? 'news');

      return (
        `INSERT INTO scraped_items (id, search_id, user_id, source_type, title, content, url, author_name, published_at, raw_metadata, created_at, content_removed_at, compliance_checked_at) VALUES (` +
        `${sqlVal(row.id)}, ${sqlVal(row.search_id)}, ${sqlVal(row.user_id)}, ${sqlVal(sourceType)}, ` +
        `${sqlVal(title)}, ${sqlVal(content)}, ${sqlVal(url)}, ${sqlVal(authorName)}, ` +
        `${sqlVal(publishedAt)}, ${sqlVal(JSON.stringify(rawMeta))}, ${sqlVal(createdAt)}, ` +
        `${sqlVal(contentRemovedAt)}, ${sqlVal(complianceCheckedAt)});`
      );
    }
    case 'qualitative_codes': {
      const createdAt = toIso(row.created_at, new Date().toISOString())!;
      return (
        `INSERT INTO qualitative_codes (id, user_id, name, color_hex, description, created_at) VALUES (` +
        `${sqlVal(row.id)}, ${sqlVal(row.user_id)}, ${sqlVal(row.name ?? '')}, ` +
        `${sqlVal(row.color_hex ?? '#6B7280')}, ${sqlVal(row.description ?? '')}, ${sqlVal(createdAt)});`
      );
    }
    case 'item_codings': {
      const createdAt = toIso(row.created_at, new Date().toISOString())!;
      return (
        `INSERT INTO item_codings (id, item_id, code_id, user_id, memo, created_at) VALUES (` +
        `${sqlVal(row.id)}, ${sqlVal(row.item_id)}, ${sqlVal(row.code_id)}, ${sqlVal(row.user_id)}, ` +
        `${sqlVal(row.memo ?? '')}, ${sqlVal(createdAt)});`
      );
    }
    case 'api_usage_logs': {
      const createdAt = toIso(row.created_at, new Date().toISOString())!;
      return (
        `INSERT INTO api_usage_logs (id, user_id, api_type, endpoint, result_count, created_at) VALUES (` +
        `${sqlVal(row.id)}, ${sqlVal(row.user_id)}, ${sqlVal(row.api_type)}, ` +
        `${sqlVal(row.endpoint ?? '')}, ${Number(row.result_count ?? 0)}, ${sqlVal(createdAt)});`
      );
    }
    case 'admin_labels': {
      const createdAt = toIso(row.created_at, new Date().toISOString())!;
      return (
        `INSERT INTO admin_labels (id, item_id, admin_user_id, label_name, color_hex, created_at) VALUES (` +
        `${sqlVal(row.id)}, ${sqlVal(row.item_id)}, ${sqlVal(row.admin_user_id)}, ` +
        `${sqlVal(row.label_name ?? '')}, ${sqlVal(row.color_hex ?? '#F59E0B')}, ${sqlVal(createdAt)});`
      );
    }
    case 'admin_comments': {
      const createdAt = toIso(row.created_at, new Date().toISOString())!;
      return (
        `INSERT INTO admin_comments (id, item_id, admin_user_id, comment_text, created_at) VALUES (` +
        `${sqlVal(row.id)}, ${sqlVal(row.item_id)}, ${sqlVal(row.admin_user_id)}, ` +
        `${sqlVal(row.comment_text ?? '')}, ${sqlVal(createdAt)});`
      );
    }
  }
}

function writeChunkedSql(
  outputDir: string,
  orderPrefix: string,
  table: TableName,
  statements: string[],
): string[] {
  const generated: string[] = [];
  if (statements.length === 0) return generated;

  let chunkIdx = 1;
  let current: string[] = [];
  let currentBytes = 0;

  const flush = () => {
    if (current.length === 0) return;
    const filename = `${orderPrefix}_${table}_${String(chunkIdx).padStart(3, '0')}.sql`;
    fs.writeFileSync(path.join(outputDir, filename), `${current.join('\n')}\n`, 'utf8');
    generated.push(filename);
    chunkIdx += 1;
    current = [];
    currentBytes = 0;
  };

  for (const stmt of statements) {
    const stmtBytes = Buffer.byteLength(stmt, 'utf8') + 1;
    if (stmtBytes > 95 * 1024) {
      throw new Error(`Single statement exceeds D1 100KB limit in ${table} (${stmtBytes} bytes)`);
    }
    if (
      current.length > 0 &&
      (current.length >= MAX_STATEMENTS_PER_FILE || currentBytes + stmtBytes > MAX_FILE_BYTES)
    ) {
      flush();
    }
    current.push(stmt);
    currentBytes += stmtBytes;
  }
  flush();
  return generated;
}

function main() {
  const { inputDir, outputDir, onlyDomain, countsFile } = parseArgs(process.argv.slice(2));

  const rawByTable = new Map<TableName, Row[]>();
  for (const t of TABLES) {
    rawByTable.set(t, loadTableRows(inputDir, t));
  }

  if (countsFile) {
    const expected = JSON.parse(fs.readFileSync(countsFile, 'utf8')) as Partial<Record<TableName, number>>;
    for (const t of TABLES) {
      const exp = expected[t];
      const got = rawByTable.get(t)!.length;
      if (typeof exp === 'number' && exp !== got) {
        throw new Error(`Count mismatch for ${t}: expected ${exp}, got ${got}`);
      }
    }
  }

  // 親子参照を保ったまま（オプションでドメイン外を除外して）整形
  let profiles = rawByTable.get('profiles')!;
  if (onlyDomain) {
    profiles = profiles.filter((p) => isAllowedEmail(String(p.email ?? ''), onlyDomain));
  }
  const validUsers = new Set(profiles.map((p) => String(p.id)));

  const searches = rawByTable
    .get('searches')!
    .filter((s) => validUsers.has(String(s.user_id)));
  const validSearches = new Set(searches.map((s) => String(s.id)));

  const scrapedItems = rawByTable
    .get('scraped_items')!
    .filter((i) => validUsers.has(String(i.user_id)) && validSearches.has(String(i.search_id)));
  const validItems = new Set(scrapedItems.map((i) => String(i.id)));

  const qualitativeCodes = rawByTable
    .get('qualitative_codes')!
    .filter((c) => validUsers.has(String(c.user_id)));
  const validCodes = new Set(qualitativeCodes.map((c) => String(c.id)));

  const itemCodings = rawByTable
    .get('item_codings')!
    .filter(
      (c) =>
        validUsers.has(String(c.user_id)) &&
        validItems.has(String(c.item_id)) &&
        validCodes.has(String(c.code_id)),
    );

  const apiUsageLogs = rawByTable
    .get('api_usage_logs')!
    .filter((l) => validUsers.has(String(l.user_id)));

  const adminLabels = rawByTable
    .get('admin_labels')!
    .filter((l) => validUsers.has(String(l.admin_user_id)) && validItems.has(String(l.item_id)));

  const adminComments = rawByTable
    .get('admin_comments')!
    .filter((c) => validUsers.has(String(c.admin_user_id)) && validItems.has(String(c.item_id)));

  const filteredMap: Record<TableName, Row[]> = {
    profiles,
    searches,
    scraped_items: scrapedItems,
    qualitative_codes: qualitativeCodes,
    item_codings: itemCodings,
    api_usage_logs: apiUsageLogs,
    admin_labels: adminLabels,
    admin_comments: adminComments,
  };

  fs.mkdirSync(outputDir, { recursive: true });
  for (const existing of fs.readdirSync(outputDir)) {
    if (existing.endsWith('.sql')) {
      fs.unlinkSync(path.join(outputDir, existing));
    }
  }

  const allFiles: string[] = [];
  TABLES.forEach((table, idx) => {
    const prefix = String(idx + 1).padStart(2, '0');
    const rows = filteredMap[table];
    const stmts = rows.map((r) => buildInsertStatement(table, r));
    const files = writeChunkedSql(outputDir, prefix, table, stmts);
    allFiles.push(...files);
    const rawCount = rawByTable.get(table)!.length;
    console.log(`${table}: ${rows.length}/${rawCount} rows -> ${files.length} file(s)`);
  });

  console.log(`Generated ${allFiles.length} SQL file(s) in ${outputDir}`);
}

main();
