// A "?" next to a field that explains it (30.11.2026): a small round button; the explanation opens on hover, on keyboard
// focus or on click (for touch), in a card that fits long text. It is placed against the window – never cut off by a
// dialog's edge – and kept fully on screen. Escape, leaving or a second click closes it.

import { useId, useRef, useState } from 'react';
import { CircleHelp } from 'lucide-react';
import { useI18n } from '../i18n/I18nProvider.jsx';

const CARD_WIDTH = 320;
const MARGIN = 8;

export function InfoTip({ label, children }) {
  const { t } = useI18n();
  const id = useId();
  const button = useRef(null);
  const [position, setPosition] = useState(null); // null = closed
  const open = () => {
    const rect = button.current.getBoundingClientRect();
    const width = Math.min(CARD_WIDTH, window.innerWidth - 2 * MARGIN);
    const left = Math.min(Math.max(rect.left + rect.width / 2 - width / 2, MARGIN), window.innerWidth - width - MARGIN);
    setPosition({ top: rect.bottom + 6, left, width });
  };
  const close = () => setPosition(null);
  return (
    <span className="inline-flex align-middle" onMouseEnter={open} onMouseLeave={close}>
      <button
        ref={button} type="button" aria-label={t('infoTip.about', { label })} aria-expanded={position !== null} aria-describedby={position ? id : undefined}
        onClick={() => (position ? close() : open())} onFocus={open} onBlur={close} onKeyDown={(event) => event.key === 'Escape' && close()}
        className="ms-1.5 flex h-5 w-5 items-center justify-center rounded-full text-subtle transition-colors transition-ui hover:bg-info-soft hover:text-link focus-visible:bg-info-soft focus-visible:text-link"
      >
        <CircleHelp aria-hidden="true" size={16} />
      </button>
      {position && (
        <span
          role="tooltip" id={id} style={{ top: position.top, left: position.left, width: position.width }}
          className="animate-rise fixed z-[70] rounded-[10px] border border-line bg-surface p-3 text-start text-[13px] font-normal leading-relaxed text-fg shadow-e3"
        >
          <span className="mb-1 flex items-center gap-1.5 font-semibold text-link"><CircleHelp aria-hidden="true" size={14} />{label}</span>
          {children}
        </span>
      )}
    </span>
  );
}
