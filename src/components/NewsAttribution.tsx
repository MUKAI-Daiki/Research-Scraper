import type { ScrapedItem } from '@/types';

/**
 * ニュース記事 API の帰属表示。
 * NewsData.io の利用規約では、データを表示する箇所に
 * 「Powered by NewsData.io API」の表示（https://newsdata.io へのリンク推奨）が求められる。
 */
export default function NewsAttribution({ items }: { items: Pick<ScrapedItem, 'raw_metadata'>[] }) {
  const usesNewsData = items.some(i => i.raw_metadata?.provider === 'newsdata');
  if (!usesNewsData) return null;

  return (
    <p className="text-[10px] text-slate-500">
      ニュース記事データ:{' '}
      <a
        href="https://newsdata.io"
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2 hover:text-slate-300"
      >
        Powered by NewsData.io API
      </a>
    </p>
  );
}
