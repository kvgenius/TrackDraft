import { Part, PartType } from '../types/part';
import { SongHistorySection } from '../types/songHistory';
import { computePartLabel, getOrderedPartIds } from './partLabel';
import { DiffLine, diffVersionLines } from './versionDiff';

/** The slice of a snapshot the helpers below need (full snapshots satisfy it). */
export interface SnapshotLike {
  title: string;
  sections: SongHistorySection[];
}

/** Display label for each section, in arrangement order -- the same names the editor shows
 * ("Verse 2", "Chorus", a custom part's own name), computed from the snapshot alone. */
export function sectionLabels(sections: SongHistorySection[]): string[] {
  const partsById = new Map<string, Part>();
  for (const s of sections) {
    if (!partsById.has(s.partId)) {
      partsById.set(s.partId, {
        id: s.partId,
        songId: '',
        partType: s.partType as PartType,
        customLabel: s.customLabel,
        noLyrics: s.noLyrics,
        direction: s.direction,
        createdAt: '',
        updatedAt: '',
      });
    }
  }
  const allParts = [...partsById.values()];
  const ordered = getOrderedPartIds(sections.map((s) => s.partId));
  return sections.map((s) => computePartLabel(partsById.get(s.partId)!, allParts, ordered));
}

export function countLyrics(sections: { lines: string[]; noLyrics?: boolean }[]): { lineCount: number; wordCount: number } {
  let lineCount = 0;
  let wordCount = 0;
  for (const s of sections) {
    for (const line of s.lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      lineCount += 1;
      wordCount += trimmed.split(/\s+/).length;
    }
  }
  return { lineCount, wordCount };
}

/** Plain-text rendering of a snapshot: `[LABEL]` then the lines, like the Full Song panel. */
export function snapshotText(snapshot: SnapshotLike, includeLabels = true): string {
  const labels = sectionLabels(snapshot.sections);
  return snapshot.sections
    .map((s, i) => {
      const body = s.lines.length > 0 ? s.lines.join('\n') : s.noLyrics ? '(Instrumental)' : '';
      return includeLabels ? `[${labels[i].toUpperCase()}]\n${body}` : body;
    })
    .join('\n\n');
}

function firstOccurrences(sections: SongHistorySection[]): Map<string, { section: SongHistorySection; label: string }> {
  const labels = sectionLabels(sections);
  const map = new Map<string, { section: SongHistorySection; label: string }>();
  sections.forEach((section, i) => {
    if (!map.has(section.partId)) map.set(section.partId, { section, label: labels[i] });
  });
  return map;
}

function countChanges(from: string[], to: string[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diffVersionLines(from, to)) {
    if (!line.text.trim()) continue;
    if (line.type === 'added') added += 1;
    else if (line.type === 'removed') removed += 1;
  }
  return { added, removed };
}

const MAX_SUMMARY_PARTS = 3;

/** One-line description of what changed between two consecutive snapshots, e.g.
 * `Edited Verse 1 (+2 −1 lines); Added Chorus`. */
export function describeChange(prev: SnapshotLike | null, next: SnapshotLike): string {
  if (!prev) return next.sections.length > 0 ? 'First snapshot' : 'Song created';

  const changes: string[] = [];
  if (prev.title !== next.title) changes.push(`Renamed song to "${next.title}"`);

  const before = firstOccurrences(prev.sections);
  const after = firstOccurrences(next.sections);

  for (const [partId, { label }] of after) {
    if (!before.has(partId)) changes.push(`Added ${label}`);
  }
  for (const [partId, { label }] of before) {
    if (!after.has(partId)) changes.push(`Removed ${label}`);
  }

  for (const [partId, now] of after) {
    const was = before.get(partId);
    if (!was) continue;
    const a = was.section;
    const b = now.section;

    if (b.versionNumber > a.versionNumber) {
      changes.push(`New version of ${now.label} (v${b.versionNumber})`);
    } else if (b.versionNumber < a.versionNumber) {
      changes.push(`Deleted a version of ${now.label}`);
    } else if (a.blob !== b.blob) {
      const { added, removed } = countChanges(a.lines, b.lines);
      if (added === 0 && removed === 0) {
        changes.push((a.rhymeScheme ?? '') !== (b.rhymeScheme ?? '') ? `Changed rhyme scheme of ${now.label}` : `Edited ${now.label}`);
      } else {
        const parts: string[] = [];
        if (added) parts.push(`+${added}`);
        if (removed) parts.push(`−${removed}`);
        changes.push(`Edited ${now.label} (${parts.join(' ')} ${added + removed === 1 ? 'line' : 'lines'})`);
      }
    }

    if (a.partType === 'custom' && (a.customLabel ?? '') !== (b.customLabel ?? '')) {
      changes.push(`Renamed ${was.label} to ${now.label}`);
    }
    if (a.noLyrics !== b.noLyrics) {
      changes.push(`${now.label} marked ${b.noLyrics ? 'instrumental' : 'as having lyrics'}`);
    }
    if (a.direction !== b.direction) {
      changes.push(`Changed audio direction of ${now.label}`);
    }
  }

  // Structure: repeats and ordering, for the sections both snapshots have.
  const count = (sections: SongHistorySection[], id: string) => sections.filter((s) => s.partId === id).length;
  for (const [partId, { label }] of after) {
    if (!before.has(partId)) continue;
    const diff = count(next.sections, partId) - count(prev.sections, partId);
    if (diff > 0) changes.push(`Repeated ${label}`);
    else if (diff < 0) changes.push(`Removed a repeat of ${label}`);
  }
  const common = (sections: SongHistorySection[]) =>
    sections.filter((s) => before.has(s.partId) && after.has(s.partId)).map((s) => s.partId);
  const orderBefore = common(prev.sections);
  const orderAfter = common(next.sections);
  const sameLength = orderBefore.length === orderAfter.length;
  if (sameLength && orderBefore.some((id, i) => id !== orderAfter[i])) changes.push('Rearranged sections');

  if (changes.length === 0) return 'Updated';
  if (changes.length <= MAX_SUMMARY_PARTS) return changes.join('; ');
  return `${changes.slice(0, MAX_SUMMARY_PARTS).join('; ')}; +${changes.length - MAX_SUMMARY_PARTS} more`;
}

export type SectionDiffStatus = 'added' | 'removed' | 'changed' | 'unchanged' | 'repeat';

export interface SectionDiff {
  label: string;
  status: SectionDiffStatus;
  lines: DiffLine[];
  noLyrics: boolean;
}

export interface SnapshotDiff {
  titleChange: { from: string; to: string } | null;
  reordered: boolean;
  sections: SectionDiff[];
}

/** Section-by-section comparison of two snapshots, in the newer snapshot's arrangement order
 * (sections that existed only in the older one are appended as removed). With no `prev`,
 * everything shows as added. */
export function diffSnapshots(prev: SnapshotLike | null, next: SnapshotLike): SnapshotDiff {
  const nextLabels = sectionLabels(next.sections);
  const before = prev ? firstOccurrences(prev.sections) : new Map();
  const seen = new Set<string>();
  const sections: SectionDiff[] = [];

  next.sections.forEach((section, i) => {
    const label = nextLabels[i];
    if (seen.has(section.partId)) {
      sections.push({ label, status: 'repeat', lines: [], noLyrics: section.noLyrics });
      return;
    }
    seen.add(section.partId);
    const was = before.get(section.partId)?.section;
    if (!was) {
      sections.push({
        label,
        status: 'added',
        lines: section.lines.map((text) => ({ type: 'added' as const, text })),
        noLyrics: section.noLyrics,
      });
      return;
    }
    const lines = diffVersionLines(was.lines, section.lines);
    const changed = lines.some((l) => l.type !== 'unchanged');
    sections.push({ label, status: changed ? 'changed' : 'unchanged', lines, noLyrics: section.noLyrics });
  });

  if (prev) {
    const prevLabels = sectionLabels(prev.sections);
    const nextIds = new Set(next.sections.map((s) => s.partId));
    const emitted = new Set<string>();
    prev.sections.forEach((section, i) => {
      if (nextIds.has(section.partId) || emitted.has(section.partId)) return;
      emitted.add(section.partId);
      sections.push({
        label: prevLabels[i],
        status: 'removed',
        lines: section.lines.map((text) => ({ type: 'removed' as const, text })),
        noLyrics: section.noLyrics,
      });
    });
  }

  let reordered = false;
  if (prev) {
    const nextIds = new Set(next.sections.map((s) => s.partId));
    const prevIds = new Set(prev.sections.map((s) => s.partId));
    const a = prev.sections.filter((s) => nextIds.has(s.partId)).map((s) => s.partId);
    const b = next.sections.filter((s) => prevIds.has(s.partId)).map((s) => s.partId);
    reordered = a.length === b.length && a.some((id, i) => id !== b[i]);
  }

  return {
    titleChange: prev && prev.title !== next.title ? { from: prev.title, to: next.title } : null,
    reordered,
    sections,
  };
}
