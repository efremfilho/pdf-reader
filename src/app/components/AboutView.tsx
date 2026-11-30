import { useEffect, useState } from 'react';
import type { AboutSectionId, UiMessages } from '../i18n.ts';

const ABOUT_SECTION_ORDER: readonly AboutSectionId[] = [
  'about-overview',
  'about-privacy',
  'about-layout',
  'about-voices',
  'about-playback',
  'about-visuals',
  'about-export',
  'about-performance',
] as const;

interface AboutViewProps {
  messages: UiMessages;
  hasOpenDocument: boolean;
  focusSection: AboutSectionId | null;
  focusNonce: number;
  onBack: () => void;
}

export function AboutView({
  messages,
  hasOpenDocument,
  focusSection,
  focusNonce,
  onBack,
}: AboutViewProps) {
  const [highlightedId, setHighlightedId] = useState<AboutSectionId | null>(focusSection);

  useEffect(() => {
    if (!focusSection) return;
    setHighlightedId(focusSection);
    const raf = requestAnimationFrame(() => {
      const el = document.getElementById(focusSection);
      el?.scrollIntoView({ behavior: 'auto', block: 'start' });
    });
    const timer = window.setTimeout(() => {
      setHighlightedId((cur) => (cur === focusSection ? null : cur));
    }, 2600);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [focusSection, focusNonce]);

  return (
    <article className="about-view" data-testid="about-view">
      <div className="about-header-bar">
        <button
          type="button"
          className="btn-secondary"
          data-testid="about-back"
          onClick={onBack}
        >
          ← {hasOpenDocument ? messages.aboutBackToReader : messages.aboutBack}
        </button>
      </div>

      <section className="card about-hero">
        <h1 className="about-title">{messages.aboutTitle}</h1>
        <p className="about-subtitle">{messages.aboutSubtitle}</p>

        <nav className="about-toc" aria-label={messages.aboutTocTitle}>
          <span className="about-toc-label">{messages.aboutTocTitle}</span>
          <div className="about-toc-pills">
            {ABOUT_SECTION_ORDER.map((id) => (
              <button
                key={id}
                type="button"
                className={`about-toc-pill ${highlightedId === id ? 'about-toc-pill-active' : ''}`}
                onClick={() => {
                  setHighlightedId(id);
                  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
              >
                {messages.aboutSections[id].title}
              </button>
            ))}
          </div>
        </nav>
      </section>

      <div className="about-sections">
        {ABOUT_SECTION_ORDER.map((id) => {
          const sec = messages.aboutSections[id];
          return (
            <section
              key={id}
              id={id}
              data-testid={`about-section-${id}`}
              className={`card about-section ${highlightedId === id ? 'about-section-highlight' : ''}`}
            >
              <h2>{sec.title}</h2>
              {sec.body.map((paragraph, idx) => (
                <p key={idx}>{paragraph}</p>
              ))}
            </section>
          );
        })}
      </div>

      <footer className="about-footer">
        build by /
        <a href="https://efrem.io/CV" target="_blank" rel="noopener noreferrer">
          efremfilho
        </a>
      </footer>
    </article>
  );
}
