import { useState, type MouseEvent } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

interface ExpandableTextProps {
  text: string;
  clampLines?: 2 | 3 | 4 | 5;
  className?: string;
  buttonClassName?: string;
  thresholdChars?: number;
}

const CLAMP_CLASS: Record<NonNullable<ExpandableTextProps['clampLines']>, string> = {
  2: 'line-clamp-2',
  3: 'line-clamp-3',
  4: 'line-clamp-4',
  5: 'line-clamp-5',
};

export default function ExpandableText({
  text,
  clampLines = 3,
  className = 'text-xs text-slate-400 leading-relaxed',
  buttonClassName = 'text-[11px] text-accent-400 hover:text-accent-300 mt-1 inline-flex items-center gap-0.5 font-medium',
  thresholdChars = 110,
}: ExpandableTextProps) {
  const [expanded, setExpanded] = useState(false);

  const lineCount = text.split('\n').length;
  const isTruncatable = text.length > thresholdChars || lineCount > clampLines;

  const toggle = (e: MouseEvent) => {
    if (!isTruncatable) return;
    e.stopPropagation();
    setExpanded((prev) => !prev);
  };

  return (
    <div className="min-w-0">
      <p
        onClick={toggle}
        title={isTruncatable ? (expanded ? 'クリックして折りたたむ' : 'クリックして全文を表示') : undefined}
        className={`break-words whitespace-pre-wrap ${className} ${
          isTruncatable ? 'cursor-pointer hover:text-slate-200 transition-colors' : ''
        } ${!expanded && isTruncatable ? CLAMP_CLASS[clampLines] : ''}`}
      >
        {text}
      </p>
      {isTruncatable && (
        <button type="button" onClick={toggle} className={buttonClassName}>
          {expanded ? (
            <>
              <ChevronUp className="h-3 w-3" /> 折りたたむ
            </>
          ) : (
            <>
              <ChevronDown className="h-3 w-3" /> 全文を表示
            </>
          )}
        </button>
      )}
    </div>
  );
}
