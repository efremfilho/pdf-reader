import { useEffect, useMemo } from 'react';
import type { Block, Doc } from '../../core/types.ts';
import type { UiMessages } from '../i18n.ts';

interface ReaderViewProps {
  doc: Doc;
  fontSizePx: number;
  messages: UiMessages;
}

function renderSentences(block: Block) {
  if (block.sentences.length === 0) return block.text;
  return block.sentences.map((s, idx) => (
    <span key={s.id} className="sentence" data-sentence-id={s.id}>
      {s.displayText}
      {idx < block.sentences.length - 1 ? ' ' : ''}
    </span>
  ));
}

export function ReaderView({ doc, fontSizePx, messages }: ReaderViewProps) {
  // Build ephemeral object URLs for cropped figures/tables and revoke cleanly on change/unmount.
  const imageUrls = useMemo(() => {
    const map = new Map<string, string>();
    for (const block of doc.blocks) {
      if (block.croppedImage) {
        const copy = new Uint8Array(block.croppedImage.byteLength);
        copy.set(block.croppedImage);
        const url = URL.createObjectURL(new Blob([copy], { type: 'image/png' }));
        map.set(block.id, url);
      }
    }
    return map;
  }, [doc.blocks]);

  useEffect(() => {
    return () => {
      for (const url of imageUrls.values()) {
        URL.revokeObjectURL(url);
      }
    };
  }, [imageUrls]);

  if (doc.isScanned) {
    return (
      <section className="reader-surface scanned-notice" data-testid="scanned-notice" role="alert">
        <h2>{messages.scannedTitle}</h2>
        <p>{messages.scannedBody}</p>
      </section>
    );
  }

  const footnotes: Block[] = [];
  const elements: React.ReactNode[] = [];
  let listGroup: Block[] = [];

  const flushList = (keySuffix: string) => {
    if (listGroup.length === 0) return;
    const items = listGroup;
    listGroup = [];
    elements.push(
      <ul key={`list-${keySuffix}`} className="reader-list">
        {items.map((item) => (
          <li key={item.id} data-block-id={item.id}>
            {item.text.replace(/^[-•*▪◦‣]\s+/, '')}
          </li>
        ))}
      </ul>,
    );
  };

  for (const block of doc.blocks) {
    if (block.type === 'footnote') {
      footnotes.push(block);
      continue;
    }

    if (block.type === 'list_item') {
      listGroup.push(block);
      continue;
    }

    flushList(block.id);

    switch (block.type) {
      case 'title':
        elements.push(
          <h1 key={block.id} className="reader-h1" data-block-id={block.id}>
            {renderSentences(block)}
          </h1>,
        );
        break;

      case 'heading': {
        const level = Math.max(2, Math.min(4, block.level ?? 2));
        if (level === 2) {
          elements.push(
            <h2 key={block.id} className="reader-h2" data-block-id={block.id}>
              {renderSentences(block)}
            </h2>,
          );
        } else if (level === 3) {
          elements.push(
            <h3 key={block.id} className="reader-h3" data-block-id={block.id}>
              {renderSentences(block)}
            </h3>,
          );
        } else {
          elements.push(
            <h4 key={block.id} className="reader-h4" data-block-id={block.id}>
              {renderSentences(block)}
            </h4>,
          );
        }
        break;
      }

      case 'paragraph':
        elements.push(
          <p key={block.id} className="reader-p" data-block-id={block.id}>
            {renderSentences(block)}
          </p>,
        );
        break;

      case 'code':
        elements.push(
          <pre key={block.id} className="reader-code" data-block-id={block.id}>
            <code>{block.text}</code>
          </pre>,
        );
        break;

      case 'formula':
        elements.push(
          <div key={block.id} className="reader-formula" data-block-id={block.id}>
            {block.text}
          </div>,
        );
        break;

      case 'table': {
        const imgUrl = imageUrls.get(block.id);
        elements.push(
          <figure key={block.id} className="reader-visual" data-block-id={block.id} data-block-type="table">
            {imgUrl ? (
              <img src={imgUrl} alt={block.caption || 'Table'} className="visual-crop" />
            ) : null}
            {block.tableRows && block.tableRows.length >= 2 && (
              <details className="table-grid-details" open={!imgUrl}>
                <summary>{messages.viewTableGrid}</summary>
                <div className="table-scroll">
                  <table className="reader-table">
                    <thead>
                      <tr>
                        {block.tableRows[0]!.map((cell, ci) => (
                          <th key={ci}>{cell}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {block.tableRows.slice(1).map((row, ri) => (
                        <tr key={ri}>
                          {row.map((cell, ci) => (
                            <td key={ci}>{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
            {block.caption && <figcaption className="visual-caption">{block.caption}</figcaption>}
            {block.summary && <p className="ai-summary">{block.summary}</p>}
          </figure>,
        );
        break;
      }

      case 'figure': {
        const imgUrl = imageUrls.get(block.id);
        elements.push(
          <figure key={block.id} className="reader-visual" data-block-id={block.id} data-block-type="figure">
            {imgUrl ? (
              <img src={imgUrl} alt={block.caption || 'Figure'} className="visual-crop" />
            ) : null}
            {block.caption && <figcaption className="visual-caption">{block.caption}</figcaption>}
            {block.summary && <p className="ai-summary">{block.summary}</p>}
          </figure>,
        );
        break;
      }
    }
  }

  flushList('end');

  return (
    <article
      className="reader-surface"
      style={{ fontSize: `${fontSizePx}px` }}
      data-testid="reader-view"
    >
      {elements}

      {footnotes.length > 0 && (
        <section className="reader-footnotes" aria-label={messages.footnotesHeading}>
          <hr />
          <h3>{messages.footnotesHeading}</h3>
          <ol>
            {footnotes.map((fn) => (
              <li key={fn.id} data-block-id={fn.id}>
                {fn.text.replace(/^\d+[.)]\s+/, '')}
              </li>
            ))}
          </ol>
        </section>
      )}
    </article>
  );
}
