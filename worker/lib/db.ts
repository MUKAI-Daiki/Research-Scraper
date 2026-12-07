/**
 * D1 のバッチサイズおよびペイロード上限を超えないよう、プリペアドステートメントを分割実行する。
 */
export async function batchInChunks(
  db: D1Database,
  statements: D1PreparedStatement[],
  chunkSize = 40,
): Promise<void> {
  for (let i = 0; i < statements.length; i += chunkSize) {
    const slice = statements.slice(i, i + chunkSize);
    if (slice.length > 0) {
      await db.batch(slice);
    }
  }
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}
