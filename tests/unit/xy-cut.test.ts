import { describe, expect, it } from 'vitest';
import { orderRegionsXyCut } from '../../src/core/layout/xy-cut.ts';
import type { BBox } from '../../src/core/types.ts';

interface BoxItem {
  id: string;
  bbox: BBox;
}

describe('recursive XY-cut reading order', () => {
  it('orders a single-column page strictly top-to-bottom', () => {
    const items: BoxItem[] = [
      { id: 'p2', bbox: { x0: 50, y0: 260, x1: 540, y1: 350 } },
      { id: 'title', bbox: { x0: 50, y0: 50, x1: 540, y1: 90 } },
      { id: 'p1', bbox: { x0: 50, y0: 120, x1: 540, y1: 230 } },
    ];
    expect(orderRegionsXyCut(items).map((i) => i.id)).toEqual(['title', 'p1', 'p2']);
  });

  it('orders a 2-column article with a full-width title and abstract above the columns', () => {
    const items: BoxItem[] = [
      { id: 'r2', bbox: { x0: 310, y0: 300, x1: 545, y1: 420 } },
      { id: 'l1', bbox: { x0: 48, y0: 150, x1: 285, y1: 270 } },
      { id: 'title', bbox: { x0: 48, y0: 50, x1: 545, y1: 85 } },
      { id: 'r1', bbox: { x0: 310, y0: 150, x1: 545, y1: 270 } },
      { id: 'abstract', bbox: { x0: 48, y0: 95, x1: 545, y1: 135 } },
      { id: 'l2', bbox: { x0: 48, y0: 300, x1: 285, y1: 420 } },
    ];
    expect(orderRegionsXyCut(items).map((i) => i.id)).toEqual([
      'title',
      'abstract',
      'l1',
      'l2',
      'r1',
      'r2',
    ]);
  });

  it('breaks column flow around a full-width table in the middle of a 2-column page', () => {
    const items: BoxItem[] = [
      { id: 'bot-r', bbox: { x0: 310, y0: 430, x1: 545, y1: 560 } },
      { id: 'top-r', bbox: { x0: 310, y0: 100, x1: 545, y1: 240 } },
      { id: 'wide-table', bbox: { x0: 48, y0: 270, x1: 545, y1: 400 } },
      { id: 'bot-l', bbox: { x0: 48, y0: 430, x1: 285, y1: 560 } },
      { id: 'top-l', bbox: { x0: 48, y0: 100, x1: 285, y1: 240 } },
    ];
    expect(orderRegionsXyCut(items).map((i) => i.id)).toEqual([
      'top-l',
      'top-r',
      'wide-table',
      'bot-l',
      'bot-r',
    ]);
  });

  it('orders a 3-column page with full-width banner cleanly left-to-right', () => {
    const items: BoxItem[] = [
      { id: 'c3-2', bbox: { x0: 390, y0: 260, x1: 545, y1: 380 } },
      { id: 'c2-1', bbox: { x0: 219, y0: 120, x1: 374, y1: 230 } },
      { id: 'banner', bbox: { x0: 48, y0: 50, x1: 545, y1: 90 } },
      { id: 'c1-2', bbox: { x0: 48, y0: 260, x1: 203, y1: 380 } },
      { id: 'c3-1', bbox: { x0: 390, y0: 120, x1: 545, y1: 230 } },
      { id: 'c2-2', bbox: { x0: 219, y0: 260, x1: 374, y1: 380 } },
      { id: 'c1-1', bbox: { x0: 48, y0: 120, x1: 203, y1: 230 } },
    ];
    expect(orderRegionsXyCut(items).map((i) => i.id)).toEqual([
      'banner',
      'c1-1',
      'c1-2',
      'c2-1',
      'c2-2',
      'c3-1',
      'c3-2',
    ]);
  });
});
