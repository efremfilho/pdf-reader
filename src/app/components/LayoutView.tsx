import { useEffect, useRef, useState } from 'react';
import type { PageLayoutDebug } from '../../core/types.ts';
import type { UiMessages } from '../i18n.ts';

interface LayoutViewProps {
  pages: PageLayoutDebug[];
  totalPageCount: number;
  messages: UiMessages;
}

const CLASS_COLORS: Record<string, string> = {
  title: '#c026d3',
  section_header: '#2563eb',
  text: '#16a34a',
  list_item: '#0d9488',
  table: '#ea580c',
  picture: '#e11d48',
  caption: '#ca8a04',
  footnote: '#7c3aed',
  formula: '#0891b2',
  code: '#4f46e5',
  page_header: '#64748b',
  page_footer: '#64748b',
};

export function LayoutView({ pages, totalPageCount, messages }: LayoutViewProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [showDropped, setShowDropped] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const clampedIdx = Math.max(0, Math.min(pages.length - 1, selectedIdx));
  const current = pages[clampedIdx];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !current) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = current.imageWidth || Math.round(current.width * 2);
    const h = current.imageHeight || Math.round(current.height * 2);
    canvas.width = w;
    canvas.height = h;

    const drawBoxes = () => {
      const sx = w / current.width;
      const sy = h / current.height;
      ctx.font = 'bold 14px system-ui, sans-serif';

      for (const region of current.regions) {
        if (region.droppedReason && !showDropped) continue;
        const color = CLASS_COLORS[region.label] ?? '#0284c7';
        const x = region.bbox.x0 * sx;
        const y = region.bbox.y0 * sy;
        const bw = (region.bbox.x1 - region.bbox.x0) * sx;
        const bh = (region.bbox.y1 - region.bbox.y0) * sy;

        ctx.save();
        ctx.strokeStyle = region.droppedReason ? '#64748b' : color;
        ctx.lineWidth = region.droppedReason ? 2 : 2.5;
        if (region.droppedReason) {
          ctx.setLineDash([6, 4]);
        }
        ctx.strokeRect(x, y, bw, bh);

        const prefix = region.readingOrder ? `#${region.readingOrder} ` : '× ';
        const conf = region.score < 1 ? ` ${(region.score * 100).toFixed(0)}%` : '';
        const tag = `${prefix}${region.label}${conf}`;
        const tagW = ctx.measureText(tag).width + 10;
        const tagH = 20;
        const tagY = Math.max(0, y - tagH);

        ctx.fillStyle = region.droppedReason ? 'rgba(100,116,139,0.9)' : color;
        ctx.fillRect(x, tagY, tagW, tagH);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(tag, x + 5, tagY + 14);
        ctx.restore();
      }
    };

    if (current.pagePng) {
      const copy = new Uint8Array(current.pagePng.byteLength);
      copy.set(current.pagePng);
      const url = URL.createObjectURL(new Blob([copy], { type: 'image/png' }));
      const img = new Image();
      let cancelled = false;
      img.onload = () => {
        if (!cancelled) {
          ctx.clearRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          drawBoxes();
        }
        URL.revokeObjectURL(url);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
      };
      img.src = url;
      return () => {
        cancelled = true;
      };
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    drawBoxes();
    return undefined;
  }, [current, showDropped]);

  if (!current) {
    return (
      <section className="card" data-testid="layout-view">
        <p className="muted-small">{messages.noRegionsYet}</p>
      </section>
    );
  }

  const ordered = current.regions
    .filter((r) => r.readingOrder !== undefined)
    .sort((a, b) => (a.readingOrder ?? 0) - (b.readingOrder ?? 0));
  const dropped = current.regions.filter((r) => r.droppedReason !== undefined);

  return (
    <section className="layout-view" data-testid="layout-view">
      <div className="layout-toolbar">
        <div className="pager">
          <button
            type="button"
            className="btn-secondary"
            aria-label={messages.prevPage}
            disabled={clampedIdx <= 0}
            onClick={() => setSelectedIdx((i) => Math.max(0, i - 1))}
          >
            ←
          </button>
          <span className="pager-label" data-testid="layout-page-label">
            {messages.pageOf(current.pageIndex + 1, totalPageCount)}
          </span>
          <button
            type="button"
            className="btn-secondary"
            aria-label={messages.nextPage}
            disabled={clampedIdx >= pages.length - 1}
            onClick={() => setSelectedIdx((i) => Math.min(pages.length - 1, i + 1))}
          >
            →
          </button>
        </div>

        <label className="checkbox-inline">
          <input
            type="checkbox"
            checked={showDropped}
            onChange={(e) => setShowDropped(e.target.checked)}
          />
          {messages.showDropped} ({dropped.length})
        </label>
      </div>

      <p className="muted-small">{messages.layoutHint}</p>

      <div className="canvas-wrap">
        <canvas ref={canvasRef} className="page-canvas" data-testid="layout-canvas" />
      </div>

      <ol className="region-summary-list" data-testid="layout-region-list">
        {ordered.map((r) => (
          <li key={`ord-${r.readingOrder}`}>
            <span
              className="swatch"
              style={{ backgroundColor: CLASS_COLORS[r.label] ?? '#0284c7' }}
            />
            <strong>#{r.readingOrder}</strong> {r.label}
            {r.score < 1 ? ` (${(r.score * 100).toFixed(0)}%)` : ''}
          </li>
        ))}
      </ol>
    </section>
  );
}
