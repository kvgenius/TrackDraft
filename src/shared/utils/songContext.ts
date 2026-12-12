import { Part } from '../types/part';
import { PartPlacement } from '../types/partPlacement';
import { PartVersion } from '../types/partVersion';
import { computePartLabel, getOrderedPartIds } from './partLabel';

export interface SongTextSection {
  placementId: string;
  /** Upper-cased display label, e.g. `VERSE 1`. */
  label: string;
  /** The section's lyric lines; for an instrumental section with nothing written, a single
   * `(Instrumental)` placeholder line. Empty when a lyric section has nothing written yet. */
  lines: string[];
  noLyrics: boolean;
}

/**
 * A song's arrangement as structured sections, using each part's latest version. The one
 * place that decides what the full song "reads" as -- the Full Song panel renders it and
 * buildSongContextText joins it for the AI.
 */
export function buildSongSections(
  placements: PartPlacement[],
  parts: Part[],
  latestVersionByPartId: Record<string, PartVersion>
): SongTextSection[] {
  const partsById = new Map(parts.map((p) => [p.id, p]));
  const orderedPartIds = getOrderedPartIds(placements.map((p) => p.partId));

  const sections: SongTextSection[] = [];
  for (const placement of placements) {
    const part = partsById.get(placement.partId);
    if (!part) continue;
    const label = computePartLabel(part, parts, orderedPartIds).toUpperCase();
    const written = latestVersionByPartId[part.id]?.lines ?? [];
    const lines = written.length > 0 ? written : part.noLyrics ? ['(Instrumental)'] : [];
    sections.push({ placementId: placement.id, label, lines, noLyrics: part.noLyrics });
  }
  return sections;
}

/**
 * Renders a song's full arrangement as `[LABEL]\nbody` sections, using each part's
 * latest version. Shared by the Live Song Panel and AI context assembly so the AI
 * sees exactly what the panel shows.
 */
export function buildSongContextText(
  placements: PartPlacement[],
  parts: Part[],
  latestVersionByPartId: Record<string, PartVersion>
): string {
  return buildSongSections(placements, parts, latestVersionByPartId)
    .map((section) => `[${section.label}]\n${section.lines.join('\n')}`)
    .join('\n\n');
}
