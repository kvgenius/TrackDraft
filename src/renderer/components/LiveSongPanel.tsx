import { useEffect, useMemo, useState } from 'react';
import { Part } from '../../shared/types/part';
import { PartPlacement } from '../../shared/types/partPlacement';
import { PartVersion } from '../../shared/types/partVersion';
import { buildSongContextText, buildSongSections } from '../../shared/utils/songContext';
import { countLyrics } from '../../shared/utils/songHistory';
import { PART_CHANGED_EVENT } from '../utils/partEvents';
import { useCopyFeedback } from '../utils/useCopyFeedback';
import SongTextView from './SongTextView';

interface Props {
  songId: string;
  placements: PartPlacement[];
  parts: Part[];
  /** Scroll the editor to this placement (clicking a section heading). */
  onJumpToPlacement?: (placementId: string) => void;
}

export default function LiveSongPanel({ songId, placements, parts, onJumpToPlacement }: Props) {
  const [latestByPartId, setLatestByPartId] = useState<Record<string, PartVersion>>({});
  const { copiedKey, copy } = useCopyFeedback(1500);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songId, placements, parts]);

  useEffect(() => {
    window.addEventListener(PART_CHANGED_EVENT, load);
    return () => window.removeEventListener(PART_CHANGED_EVENT, load);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songId]);

  async function load() {
    const versions = await window.electronAPI.partVersions.getLatestForSong(songId);
    const map: Record<string, PartVersion> = {};
    for (const v of versions) map[v.partId] = v;
    setLatestByPartId(map);
  }

  const sections = useMemo(
    () => buildSongSections(placements, parts, latestByPartId),
    [placements, parts, latestByPartId]
  );
  const fullText = useMemo(
    () => buildSongContextText(placements, parts, latestByPartId),
    [placements, parts, latestByPartId]
  );
  const { lineCount, wordCount } = useMemo(
    () => countLyrics(sections.filter((s) => !s.noLyrics)),
    [sections]
  );
  const hasText = sections.some((s) => !s.noLyrics && s.lines.some((l) => l.trim()));

  function lyricsOnly(): string {
    return sections
      .filter((s) => !s.noLyrics)
      .map((s) => s.lines.join('\n'))
      .filter((body) => body.trim())
      .join('\n\n');
  }

  return (
    <div className="live-song-panel">
      <div className="live-song-header">
        <div>
          <h2 style={{ fontSize: 15, margin: 0 }}>Full Song</h2>
          <div className="text-muted live-song-stats">
            {hasText ? `${lineCount} lines · ${wordCount} words` : 'Updates as you write'}
          </div>
        </div>
        <div className="live-song-actions">
          <button
            className="btn"
            onClick={() => copy('lyrics', lyricsOnly())}
            disabled={!hasText}
            title="Copy the lyrics without the [SECTION] labels"
          >
            {copiedKey === 'lyrics' ? 'Copied!' : 'Lyrics only'}
          </button>
          <button
            className="btn"
            onClick={() => copy('all', fullText)}
            disabled={!fullText.trim()}
            title="Copy the whole song with [SECTION] labels"
          >
            {copiedKey === 'all' ? 'Copied!' : 'Copy'}
          </button>
        </div>
      </div>
      <SongTextView
        sections={sections.map((s) => ({ key: s.placementId, label: s.label, lines: s.lines }))}
        onJump={onJumpToPlacement}
      />
    </div>
  );
}
