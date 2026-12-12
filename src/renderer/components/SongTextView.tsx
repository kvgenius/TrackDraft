import { useCopyFeedback } from '../utils/useCopyFeedback';

export interface SongTextViewSection {
  key: string;
  /** Shown as `[LABEL]`. */
  label: string;
  lines: string[];
}

interface Props {
  sections: SongTextViewSection[];
  /** Makes each section heading a link, e.g. to scroll the editor to that part. */
  onJump?: (key: string) => void;
  emptyMessage?: string;
}

function CopyIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 5.5V3.5a1.5 1.5 0 0 0-1.5-1.5H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M3 8.5l3.2 3.2L13 4.8" />
    </svg>
  );
}

/**
 * Read-only lyrics, laid out one element per line so any line can be copied with one click
 * (hover a line) while ordinary click-drag / triple-click selection keeps working. The copy
 * buttons are user-select:none, so selecting across lines never picks up button text.
 */
export default function SongTextView({ sections, onJump, emptyMessage = 'Nothing written yet.' }: Props) {
  const { copiedKey, copy } = useCopyFeedback();

  if (sections.length === 0 || sections.every((s) => s.lines.every((l) => !l.trim()))) {
    return <p className="text-muted song-text-empty">{emptyMessage}</p>;
  }

  return (
    <div className="song-text">
      {sections.map((section) => {
        const sectionKey = `s:${section.key}`;
        const written = section.lines.some((l) => l.trim());
        return (
          <section key={section.key} className="song-text-section">
            <div className="song-text-heading">
              {onJump ? (
                <button className="song-text-label song-text-label-link" onClick={() => onJump(section.key)} title="Jump to this section">
                  [{section.label}]
                </button>
              ) : (
                <span className="song-text-label">[{section.label}]</span>
              )}
              {written && (
                <button
                  className={`line-copy-btn${copiedKey === sectionKey ? ' copied' : ''}`}
                  onClick={() => copy(sectionKey, section.lines.join('\n'))}
                  title={copiedKey === sectionKey ? 'Copied' : 'Copy this section'}
                  aria-label={`Copy ${section.label}`}
                >
                  {copiedKey === sectionKey ? <CheckIcon /> : <CopyIcon />}
                </button>
              )}
            </div>
            {section.lines.map((line, i) => {
              if (!line.trim()) return <div key={i} className="song-line song-line-blank" />;
              const lineKey = `l:${section.key}:${i}`;
              return (
                <div key={i} className="song-line">
                  <span className="song-line-text">{line}</span>
                  <button
                    className={`line-copy-btn${copiedKey === lineKey ? ' copied' : ''}`}
                    onClick={() => copy(lineKey, line)}
                    title={copiedKey === lineKey ? 'Copied' : 'Copy this line'}
                    aria-label="Copy line"
                  >
                    {copiedKey === lineKey ? <CheckIcon /> : <CopyIcon />}
                  </button>
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
