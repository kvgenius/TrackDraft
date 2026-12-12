import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  SongHistoryEntry,
  SongHistorySnapshot,
  SongHistoryVerification,
} from '../../shared/types/songHistory';
import { diffSnapshots, sectionLabels, snapshotText } from '../../shared/utils/songHistory';
import { useCopyFeedback } from '../utils/useCopyFeedback';
import SongTextView from './SongTextView';

interface Props {
  songId: string;
  /** True while the History tab is showing -- the list is (re)loaded each time it opens. */
  active: boolean;
  /** Called after a restore, so the page can reload the song's parts and arrangement. */
  onRestored: () => void;
}

const PAGE_SIZE = 200;

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(iso) === dayKey(today.toISOString())) return 'Today';
  if (dayKey(iso) === dayKey(yesterday.toISOString())) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function kindMark(kind: SongHistoryEntry['kind']): { glyph: string; title: string } {
  if (kind === 'milestone') return { glyph: '◆', title: 'Milestone' };
  if (kind === 'restore') return { glyph: '↺', title: 'Restore' };
  return { glyph: '•', title: 'Automatic snapshot' };
}

export default function SongHistory({ songId, active, onRestored }: Props) {
  const [entries, setEntries] = useState<SongHistoryEntry[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ snapshot: SongHistorySnapshot; previous: SongHistorySnapshot | null } | null>(null);
  const [verification, setVerification] = useState<SongHistoryVerification | null>(null);
  const [mode, setMode] = useState<'changes' | 'text'>('changes');
  const [onlyMarked, setOnlyMarked] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [milestoneLabel, setMilestoneLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { copiedKey, copy } = useCopyFeedback(1500);

  const load = useCallback(async () => {
    const [list, check] = await Promise.all([
      window.electronAPI.songHistory.list(songId),
      window.electronAPI.songHistory.verify(songId),
    ]);
    setEntries(list);
    setVerification(check);
    setSelectedId((current) => (current && list.some((e) => e.id === current) ? current : list[0]?.id ?? null));
  }, [songId]);

  useEffect(() => {
    if (active) load();
  }, [active, load]);

  // Load the selected snapshot and the one before it (for the "what changed" view).
  useEffect(() => {
    if (!selectedId || !entries) {
      setSelected(null);
      return;
    }
    let cancelled = false;
    const index = entries.findIndex((e) => e.id === selectedId);
    const previousId = index >= 0 ? entries[index + 1]?.id : undefined; // list is newest-first
    Promise.all([
      window.electronAPI.songHistory.get(selectedId),
      previousId ? window.electronAPI.songHistory.get(previousId) : Promise.resolve(null),
    ]).then(([snapshot, previous]) => {
      if (!cancelled && snapshot) setSelected({ snapshot, previous });
    });
    return () => {
      cancelled = true;
    };
  }, [selectedId, entries]);

  const visibleEntries = useMemo(() => {
    const filtered = (entries ?? []).filter((e) => !onlyMarked || e.kind !== 'auto');
    return filtered;
  }, [entries, onlyMarked]);

  const grouped = useMemo(() => {
    const groups: { key: string; label: string; items: SongHistoryEntry[] }[] = [];
    for (const entry of visibleEntries.slice(0, visibleCount)) {
      const key = dayKey(entry.createdAt);
      const last = groups[groups.length - 1];
      if (last && last.key === key) last.items.push(entry);
      else groups.push({ key, label: dayLabel(entry.createdAt), items: [entry] });
    }
    return groups;
  }, [visibleEntries, visibleCount]);

  const diff = useMemo(
    () => (selected ? diffSnapshots(selected.previous, selected.snapshot) : null),
    [selected]
  );
  const textSections = useMemo(() => {
    if (!selected) return [];
    const labels = sectionLabels(selected.snapshot.sections);
    return selected.snapshot.sections.map((s, i) => ({
      key: `${i}`,
      label: labels[i].toUpperCase(),
      lines: s.lines.length > 0 ? s.lines : s.noLyrics ? ['(Instrumental)'] : [],
    }));
  }, [selected]);

  async function handleMilestone() {
    setBusy(true);
    try {
      await window.electronAPI.songHistory.milestone(songId, milestoneLabel);
      setMilestoneLabel('');
      await load();
      setNotice('Milestone saved.');
    } finally {
      setBusy(false);
    }
  }

  async function handleExport() {
    setBusy(true);
    try {
      const result = await window.electronAPI.songHistory.export(songId);
      if (result.status === 'saved') setNotice(`Writing record saved to ${result.path}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleRestore() {
    if (!selected) return;
    const when = new Date(selected.snapshot.createdAt).toLocaleString();
    if (
      !confirm(
        `Restore the song to how it was on ${when}?\n\nYour current version is saved to the history first, so you can always come back to it.`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      await window.electronAPI.songHistory.restore(selected.snapshot.id);
      await load();
      onRestored();
      setNotice('Restored. Your previous version is still in the timeline.');
    } finally {
      setBusy(false);
    }
  }

  if (entries === null) return <div className="text-muted">Loading history…</div>;

  const first = entries[entries.length - 1];
  const markedCount = entries.filter((e) => e.kind === 'milestone').length;
  const isNewest = selected && entries[0]?.id === selected.snapshot.id;

  return (
    <div className="history-tab">
      <div className="history-toolbar">
        <div className="history-summary">
          <strong>
            {entries.length} snapshot{entries.length === 1 ? '' : 's'}
          </strong>
          {first && <span className="text-muted"> · since {new Date(first.createdAt).toLocaleDateString()}</span>}
          {markedCount > 0 && (
            <span className="text-muted">
              {' '}
              · {markedCount} milestone{markedCount === 1 ? '' : 's'}
            </span>
          )}
          {verification && (
            <span
              className={`history-chain ${verification.ok ? 'ok' : 'broken'}`}
              title={
                verification.ok
                  ? 'Every snapshot is hash-linked to the one before it, so changing or removing an earlier snapshot afterwards would be detectable.'
                  : 'A snapshot or its text no longer matches its recorded hash -- the history was altered outside TrackDraft.'
              }
            >
              {verification.ok ? '✓ History chain intact' : '⚠ History chain broken'}
            </span>
          )}
        </div>
        <div className="history-actions">
          <input
            className="history-milestone-input"
            value={milestoneLabel}
            maxLength={120}
            placeholder="Name a milestone (optional), e.g. “first full draft”"
            onChange={(e) => setMilestoneLabel(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !busy && handleMilestone()}
          />
          <button className="btn btn-primary" onClick={handleMilestone} disabled={busy}>
            ◆ Save milestone
          </button>
          <button
            className="btn"
            onClick={handleExport}
            disabled={busy}
            title="Save a readable record of how this song was written (every snapshot and what changed)"
          >
            Export writing record
          </button>
        </div>
      </div>

      {notice && (
        <div className="history-notice" role="status" onClick={() => setNotice(null)} title="Click to dismiss">
          {notice}
        </div>
      )}

      <p className="text-muted history-blurb">
        TrackDraft snapshots the whole song as you write — small, deduplicated, and only when something actually
        changes. Pick any point to see what changed, copy lines from it, or restore it.
      </p>

      <div className="history-layout">
        <aside className="history-list">
          <label className="history-filter">
            <input type="checkbox" checked={onlyMarked} onChange={(e) => setOnlyMarked(e.target.checked)} />
            Milestones &amp; restores only
          </label>
          {grouped.length === 0 && <p className="text-muted">Nothing here yet.</p>}
          {grouped.map((group) => (
            <div key={group.key}>
              <div className="history-day">{group.label}</div>
              <ul>
                {group.items.map((entry) => {
                  const mark = kindMark(entry.kind);
                  return (
                    <li key={entry.id}>
                      <button
                        className={`history-entry kind-${entry.kind}${entry.id === selectedId ? ' selected' : ''}`}
                        onClick={() => setSelectedId(entry.id)}
                      >
                        <span className="history-entry-mark" title={mark.title}>
                          {mark.glyph}
                        </span>
                        <span className="history-entry-body">
                          <span className="history-entry-time">{timeLabel(entry.createdAt)}</span>
                          {entry.label && <span className="history-entry-label">{entry.label}</span>}
                          <span className="history-entry-summary">{entry.summary}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {visibleEntries.length > visibleCount && (
            <button className="btn" style={{ width: '100%', marginTop: 8 }} onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}>
              Show older ({visibleEntries.length - visibleCount} more)
            </button>
          )}
        </aside>

        <section className="history-preview">
          {!selected && <p className="text-muted">Select a snapshot.</p>}
          {selected && diff && (
            <>
              <div className="history-preview-header">
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ margin: 0, fontSize: 15 }}>
                    {new Date(selected.snapshot.createdAt).toLocaleString(undefined, {
                      dateStyle: 'medium',
                      timeStyle: 'medium',
                    })}
                  </h3>
                  <div className="text-muted" style={{ fontSize: 13 }}>
                    {selected.snapshot.label ? `“${selected.snapshot.label}” · ` : ''}
                    {selected.snapshot.summary} · {selected.snapshot.lineCount} lines, {selected.snapshot.wordCount} words
                  </div>
                  <div className="history-hash" title="Chain hash of this snapshot">
                    {selected.snapshot.hash.slice(0, 16)}
                  </div>
                </div>
                <div className="history-preview-actions">
                  <button
                    className="btn"
                    onClick={() => copy('snapshot', snapshotText(selected.snapshot))}
                    title="Copy this snapshot's lyrics"
                  >
                    {copiedKey === 'snapshot' ? 'Copied!' : 'Copy'}
                  </button>
                  <button
                    className="btn btn-primary"
                    onClick={handleRestore}
                    disabled={busy || !!isNewest}
                    title={isNewest ? 'This is already the current version' : 'Make the song match this snapshot'}
                  >
                    ↺ Restore this version
                  </button>
                </div>
              </div>

              <div className="history-mode">
                <button className={`song-tab-btn${mode === 'changes' ? ' active' : ''}`} onClick={() => setMode('changes')}>
                  What changed
                </button>
                <button className={`song-tab-btn${mode === 'text' ? ' active' : ''}`} onClick={() => setMode('text')}>
                  Full lyrics
                </button>
              </div>

              {mode === 'text' ? (
                <SongTextView sections={textSections} emptyMessage="This snapshot has no lyrics yet." />
              ) : (
                <ChangesView diff={diff} isFirst={!selected.previous} />
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

function ChangesView({ diff, isFirst }: { diff: ReturnType<typeof diffSnapshots>; isFirst: boolean }) {
  const changed = diff.sections.filter((s) => s.status !== 'unchanged' && s.status !== 'repeat');
  const unchangedCount = diff.sections.filter((s) => s.status === 'unchanged' || s.status === 'repeat').length;

  if (!diff.titleChange && !diff.reordered && changed.length === 0) {
    return (
      <p className="text-muted">
        {isFirst ? 'The song was empty when history started.' : 'No lyric changes in this snapshot.'}
      </p>
    );
  }

  return (
    <div>
      {diff.titleChange && (
        <p className="history-note">
          Title: <s>{diff.titleChange.from}</s> → <strong>{diff.titleChange.to}</strong>
        </p>
      )}
      {diff.reordered && <p className="history-note">Sections were rearranged.</p>}
      {changed.map((section, i) => (
        <div key={i} className="history-section-diff">
          <div className="history-section-title">
            [{section.label.toUpperCase()}]
            {section.status === 'added' && <span className="history-badge added">new</span>}
            {section.status === 'removed' && <span className="history-badge removed">removed</span>}
          </div>
          <div className="version-diff-body">
            {section.lines
              .filter((l) => l.type !== 'unchanged' || section.status === 'changed')
              .map((line, j) => (
                <div
                  key={j}
                  className={`version-diff-line${
                    line.type === 'added' ? ' version-diff-added' : line.type === 'removed' ? ' version-diff-removed' : ''
                  }`}
                >
                  {line.type === 'added' ? '+ ' : line.type === 'removed' ? '− ' : '  '}
                  {line.text || ' '}
                </div>
              ))}
          </div>
        </div>
      ))}
      {unchangedCount > 0 && (
        <p className="text-muted" style={{ fontSize: 12 }}>
          {unchangedCount} other section{unchangedCount === 1 ? '' : 's'} unchanged.
        </p>
      )}
    </div>
  );
}
