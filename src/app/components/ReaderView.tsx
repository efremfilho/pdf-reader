import { useEffect, useMemo } from 'react';
import type { VisualReadMode } from '../../core/tts/types.ts';
import type { Block, Doc } from '../../core/types.ts';
import type { VisualSummarizerId } from '../../core/visual/types.ts';
import type { UiMessages } from '../i18n.ts';

interface ReaderViewProps {
  doc: Doc;
  fontSizePx: number;
  visualsMode?: VisualReadMode;
  activeSummarizerId?: VisualSummarizerId;
  vlmOptIn?: boolean;
  messages: UiMessages;
  onSelectSentence?: (sentenceId: string) => void;
  onEnableVisualAi?: () => void;
}

export function ReaderView({
  doc,
  fontSizePx,
  visualsMode = 'summary',
  activeSummarizerId = 'caption-only',
  vlmOptIn = false,
  messages,
  onSelectSentence,
  onEnableVisualAi,
}: ReaderViewProps) {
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

  const renderSentences = (block: Block, fallbackText?: string) => {
    if (block.sentences.length === 0) {
      return fallbackText ?? block.text;
    }
    return block.sentences.map((s, idx) => (
      <span
        key={s.id}
        className="sentence"
        data-sentence-id={s.id}
        onClick={() => onSelectSentence?.(s.id)}
      >
        {s.displayText}
        {idx < block.sentences.length - 1 ? ' ' : ''}
      </span>
    ));
  };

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
  let tableCounter = 0;
  let figureCounter = 0;

  const showEnableVisualAiHint =
    visualsMode === 'summary' &&
    activeSummarizerId === 'caption-only' &&
    !vlmOptIn &&
    Boolean(onEnableVisualAi);
  const showPendingVisualAiStatus =
    visualsMode === 'summary' &&
    (vlmOptIn || activeSummarizerId === 'vlm-qwen35' || activeSummarizerId === 'chrome-prompt-api');

  const flushList = (keySuffix: string) => {
    if (listGroup.length === 0) return;
    const items = listGroup;
    listGroup = [];
    elements.push(
      <ul key={`list-${keySuffix}`} className="reader-list">
        {items.map((item) => (
          <li key={item.id} data-block-id={item.id}>
            {renderSentences(item)}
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
            <code>{renderSentences(block)}</code>
          </pre>,
        );
        break;

      case 'formula':
        elements.push(
          <div key={block.id} className="reader-formula" data-block-id={block.id}>
            {renderSentences(block)}
          </div>,
        );
        break;

      case 'table': {
        tableCounter++;
        const imgUrl = imageUrls.get(block.id);
        const visualSentenceId = block.sentences[0]?.id ?? `${block.id}-visual`;
        const defaultLabel = doc.language === 'pt' ? `Tabela ${tableCounter}` : `Table ${tableCounter}`;
        const captionAnchor = Boolean(block.caption);
        const summaryAnchor = !captionAnchor && Boolean(block.summary);
        elements.push(
          <figure key={block.id} className="reader-visual" data-block-id={block.id} data-block-type="table">
            {imgUrl ? (
              <img
                src={imgUrl}
                alt={block.caption || defaultLabel}
                className="visual-crop visual-crop-clickable"
                onClick={() => onSelectSentence?.(visualSentenceId)}
              />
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
            {captionAnchor ? (
              <figcaption className="visual-caption">
                <span
                  className="sentence"
                  data-sentence-id={visualSentenceId}
                  onClick={() => onSelectSentence?.(visualSentenceId)}
                >
                  {block.caption}
                </span>
              </figcaption>
            ) : !summaryAnchor ? (
              <figcaption className="visual-caption visual-caption-auto">
                <span
                  className="sentence"
                  data-sentence-id={visualSentenceId}
                  onClick={() => onSelectSentence?.(visualSentenceId)}
                >
                  {defaultLabel}
                </span>
              </figcaption>
            ) : null}
            {block.summary ? (
              <p
                className="ai-summary"
                data-testid={`ai-summary-${block.id}`}
                onClick={() => onSelectSentence?.(visualSentenceId)}
              >
                <span className="ai-summary-badge">{messages.aiSummaryBadge}</span>{' '}
                <span
                  className="sentence"
                  data-sentence-id={summaryAnchor ? visualSentenceId : undefined}
                >
                  {block.summary}
                </span>
              </p>
            ) : showPendingVisualAiStatus ? (
              <p className="visual-ai-pending muted-small">{messages.visualSummaryPending}</p>
            ) : showEnableVisualAiHint ? (
              <div className="visual-ai-cta">
                <button
                  type="button"
                  className="btn-ghost visual-enable-ai-btn"
                  data-testid="visual-enable-ai"
                  onClick={onEnableVisualAi}
                >
                  {messages.visualEnableAiInline}
                </button>
              </div>
            ) : null}
          </figure>,
        );
        break;
      }

      case 'figure': {
        figureCounter++;
        const imgUrl = imageUrls.get(block.id);
        const visualSentenceId = block.sentences[0]?.id ?? `${block.id}-visual`;
        const defaultLabel = doc.language === 'pt' ? `Figura ${figureCounter}` : `Figure ${figureCounter}`;
        const captionAnchor = Boolean(block.caption);
        const summaryAnchor = !captionAnchor && Boolean(block.summary);
        elements.push(
          <figure key={block.id} className="reader-visual" data-block-id={block.id} data-block-type="figure">
            {imgUrl ? (
              <img
                src={imgUrl}
                alt={block.caption || defaultLabel}
                className="visual-crop visual-crop-clickable"
                onClick={() => onSelectSentence?.(visualSentenceId)}
              />
            ) : null}
            {captionAnchor ? (
              <figcaption className="visual-caption">
                <span
                  className="sentence"
                  data-sentence-id={visualSentenceId}
                  onClick={() => onSelectSentence?.(visualSentenceId)}
                >
                  {block.caption}
                </span>
              </figcaption>
            ) : !summaryAnchor ? (
              <figcaption className="visual-caption visual-caption-auto">
                <span
                  className="sentence"
                  data-sentence-id={visualSentenceId}
                  onClick={() => onSelectSentence?.(visualSentenceId)}
                >
                  {defaultLabel}
                </span>
              </figcaption>
            ) : null}
            {block.summary ? (
              <p
                className="ai-summary"
                data-testid={`ai-summary-${block.id}`}
                onClick={() => onSelectSentence?.(visualSentenceId)}
              >
                <span className="ai-summary-badge">{messages.aiSummaryBadge}</span>{' '}
                <span
                  className="sentence"
                  data-sentence-id={summaryAnchor ? visualSentenceId : undefined}
                >
                  {block.summary}
                </span>
              </p>
            ) : showPendingVisualAiStatus ? (
              <p className="visual-ai-pending muted-small">{messages.visualSummaryPending}</p>
            ) : showEnableVisualAiHint ? (
              <div className="visual-ai-cta">
                <button
                  type="button"
                  className="btn-ghost visual-enable-ai-btn"
                  data-testid="visual-enable-ai"
                  onClick={onEnableVisualAi}
                >
                  {messages.visualEnableAiInline}
                </button>
              </div>
            ) : null}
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
          <ul className="footnote-list">
            {footnotes.map((fn) => (
              <li key={fn.id} data-block-id={fn.id}>
                {renderSentences(fn)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
