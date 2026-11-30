import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AboutSectionId, UiMessages } from '../i18n.ts';

interface InfoTooltipProps {
  topic: string;
  text: string;
  sectionId: AboutSectionId;
  messages: UiMessages;
  onOpenAbout: (sectionId: AboutSectionId) => void;
  testId?: string;
}

export function InfoTooltip({
  topic,
  text,
  sectionId,
  messages,
  onOpenAbout,
  testId,
}: InfoTooltipProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const updatePosition = () => {
      const btn = triggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const popWidth = Math.min(272, window.innerWidth - 24);
      const popHeight = popoverRef.current?.offsetHeight ?? 140;

      // Center horizontally around trigger, clamped safely inside viewport.
      let left = rect.left + rect.width / 2 - popWidth / 2;
      left = Math.max(12, Math.min(window.innerWidth - popWidth - 12, left));

      // Place below if enough room, otherwise flip above.
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      let top =
        spaceBelow >= popHeight + 8 || rect.top < popHeight + 20
          ? rect.bottom + 8
          : rect.top - popHeight - 8;
      top = Math.max(12, Math.min(window.innerHeight - popHeight - 12, top));

      setCoords({ top, left });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <span className="info-tooltip-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="info-tooltip-trigger"
        aria-label={messages.tooltipInfoAria(topic)}
        aria-expanded={open}
        data-testid={testId ?? `tooltip-trigger-${sectionId}`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        ?
      </button>

      {open && (
        <div
          ref={popoverRef}
          className="info-tooltip-popover"
          role="dialog"
          aria-label={topic}
          data-testid={`tooltip-popover-${sectionId}`}
          style={
            coords
              ? { top: `${coords.top}px`, left: `${coords.left}px` }
              : { visibility: 'hidden' }
          }
          onClick={(e) => e.stopPropagation()}
        >
          <p className="info-tooltip-text">{text}</p>
          <button
            type="button"
            className="info-tooltip-link"
            data-testid={`tooltip-link-${sectionId}`}
            onClick={() => {
              setOpen(false);
              onOpenAbout(sectionId);
            }}
          >
            {messages.learnMoreAbout}
          </button>
        </div>
      )}
    </span>
  );
}
