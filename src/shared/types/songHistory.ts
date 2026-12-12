/**
 * Song-level history: an append-only record of how a whole song came to be.
 *
 * Part versions (v1, v2, ...) only exist where the writer chose to duplicate one, and typing
 * overwrites the latest version in place, so on their own they can't show the song's
 * evolution. Each history entry is a snapshot of the *whole* song -- its title, its
 * arrangement, and every section's text -- taken automatically as the writer works.
 *
 * Storage is deliberately cheap: an entry holds only a small manifest, and each section's
 * text lives once in a content-addressed blob table, so an unchanged section costs ~60
 * bytes per snapshot no matter how long it is.
 */

/** 'auto' = taken by the app as the song changed; 'milestone' = the writer pinned it;
 * 'restore' = the result of restoring an earlier snapshot. */
export type SongHistoryKind = 'auto' | 'milestone' | 'restore';

/** One placement in the arrangement, as stored in an entry's manifest. */
export interface HistoryManifestSection {
  partId: string;
  partType: string;
  customLabel: string | null;
  noLyrics: boolean;
  direction: string;
  versionNumber: number;
  /** Hash of the section's content blob ({ lines, rhymeScheme }). */
  blob: string;
}

export interface HistoryManifest {
  title: string;
  sections: HistoryManifestSection[];
}

/** What the timeline list needs -- no manifest, so listing a long history stays cheap. */
export interface SongHistoryEntry {
  id: string;
  songId: string;
  createdAt: string;
  kind: SongHistoryKind;
  /** Writer's note on a milestone ('' otherwise). */
  label: string;
  /** Human-readable description of what changed since the previous entry. */
  summary: string;
  sectionCount: number;
  lineCount: number;
  wordCount: number;
  /** Chain hash: covers this entry's content and the previous entry's hash. */
  hash: string;
}

export interface SongHistorySection extends HistoryManifestSection {
  lines: string[];
  rhymeScheme: string | null;
}

/** An entry with its manifest resolved to actual text. */
export interface SongHistorySnapshot extends SongHistoryEntry {
  title: string;
  sections: SongHistorySection[];
}

export interface SongHistoryVerification {
  ok: boolean;
  entryCount: number;
  /** Id of the first entry whose hash doesn't match what it should be, when !ok. */
  brokenAtId: string | null;
}

export interface SongHistoryExportResult {
  status: 'saved' | 'cancelled';
  path?: string;
}
