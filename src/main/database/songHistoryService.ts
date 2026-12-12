import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { transaction } from './schema';
import {
  HistoryManifest,
  HistoryManifestSection,
  SongHistoryEntry,
  SongHistoryKind,
  SongHistorySection,
  SongHistorySnapshot,
  SongHistoryVerification,
} from '../../shared/types/songHistory';
import { countLyrics, describeChange } from '../../shared/utils/songHistory';

/** Typing is captured at most this often per song: the first keystroke of a burst schedules a
 * capture this long afterwards, and nothing more is scheduled until it has fired. */
const EDIT_CAPTURE_DELAY_MS = 15_000;
/** ...and never closer than this to the previous typing capture, so a long session produces
 * roughly one snapshot a minute rather than one per autosave. */
const EDIT_MIN_INTERVAL_MS = 60_000;

const BLOB_HASH_LENGTH = 24;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Content address of a section's text: stable for identical lines + rhyme scheme. */
function blobContent(lines: string[], rhymeScheme: string | null): string {
  return JSON.stringify({ lines, rhymeScheme: rhymeScheme ?? null });
}

function blobHash(content: string): string {
  return sha256(content).slice(0, BLOB_HASH_LENGTH);
}

function chainHash(prevHash: string, createdAt: string, kind: string, label: string, manifestJson: string): string {
  return sha256([prevHash, createdAt, kind, label, manifestJson].join('\n'));
}

// Manifests are stored with short keys and omit default values -- a snapshot is written every
// minute or so while typing, so each one should be as small as it can reasonably be.
function packManifest(manifest: HistoryManifest): string {
  return JSON.stringify({
    t: manifest.title,
    s: manifest.sections.map((s) => {
      const packed: Record<string, unknown> = { p: s.partId, y: s.partType, v: s.versionNumber, b: s.blob };
      if (s.customLabel !== null) packed.l = s.customLabel;
      if (s.noLyrics) packed.n = 1;
      if (s.direction) packed.d = s.direction;
      return packed;
    }),
  });
}

function unpackManifest(json: string): HistoryManifest {
  const raw = JSON.parse(json);
  return {
    title: raw.t ?? '',
    sections: (raw.s ?? []).map(
      (s: any): HistoryManifestSection => ({
        partId: s.p,
        partType: s.y,
        customLabel: s.l ?? null,
        noLyrics: s.n === 1,
        direction: s.d ?? '',
        versionNumber: s.v,
        blob: s.b,
      })
    ),
  };
}

interface EntryRow {
  id: string;
  songId: string;
  createdAt: string;
  kind: SongHistoryKind;
  label: string;
  summary: string;
  sectionCount: number;
  lineCount: number;
  wordCount: number;
  hash: string;
  prevHash: string;
  manifest?: string;
}

const ENTRY_COLUMNS = `
  id, song_id as songId, created_at as createdAt, kind, label, summary,
  section_count as sectionCount, line_count as lineCount, word_count as wordCount,
  hash, prev_hash as prevHash
`;

function toEntry(row: EntryRow): SongHistoryEntry {
  return {
    id: row.id,
    songId: row.songId,
    createdAt: row.createdAt,
    kind: row.kind,
    label: row.label,
    summary: row.summary,
    sectionCount: Number(row.sectionCount),
    lineCount: Number(row.lineCount),
    wordCount: Number(row.wordCount),
    hash: row.hash,
  };
}

/**
 * Owns the song-level history tables: taking snapshots (cheaply and only when something
 * actually changed), reading them back as full text, restoring one, and checking the chain.
 */
export class SongHistoryService {
  private editTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private lastEditCaptureAt = new Map<string, number>();

  constructor(private db: DatabaseSync) {}

  // ---- reading -----------------------------------------------------------------------

  private queryRows(sql: string, ...params: (string | number)[]): EntryRow[] {
    return this.db.prepare(sql).all(...params) as unknown as EntryRow[];
  }

  /** Newest first. Rows carry no manifest, so this stays cheap however long the history is. */
  list(songId: string): SongHistoryEntry[] {
    this.ensureBaseline(songId);
    return this.queryRows(
      `SELECT ${ENTRY_COLUMNS} FROM song_history WHERE song_id = ? ORDER BY created_at DESC, rowid DESC`,
      songId
    ).map(toEntry);
  }

  private getRow(id: string): EntryRow | null {
    return this.queryRows(`SELECT ${ENTRY_COLUMNS}, manifest FROM song_history WHERE id = ?`, id)[0] ?? null;
  }

  private latestRow(songId: string): EntryRow | null {
    return (
      this.queryRows(
        `SELECT ${ENTRY_COLUMNS}, manifest FROM song_history WHERE song_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        songId
      )[0] ?? null
    );
  }

  private loadBlobs(songId: string, hashes: string[]): Map<string, { lines: string[]; rhymeScheme: string | null }> {
    const blobs = new Map<string, { lines: string[]; rhymeScheme: string | null }>();
    const stmt = this.db.prepare(`SELECT content FROM history_blobs WHERE song_id = ? AND hash = ?`);
    for (const hash of new Set(hashes)) {
      const row = stmt.get(songId, hash) as { content: string } | undefined;
      if (row) {
        const parsed = JSON.parse(row.content);
        blobs.set(hash, { lines: parsed.lines ?? [], rhymeScheme: parsed.rhymeScheme ?? null });
      }
    }
    return blobs;
  }

  private resolve(row: EntryRow): SongHistorySnapshot {
    const manifest = unpackManifest(row.manifest!);
    const blobs = this.loadBlobs(row.songId, manifest.sections.map((s) => s.blob));
    const sections: SongHistorySection[] = manifest.sections.map((s) => {
      const blob = blobs.get(s.blob);
      return { ...s, lines: blob?.lines ?? [], rhymeScheme: blob?.rhymeScheme ?? null };
    });
    return { ...toEntry(row), title: manifest.title, sections };
  }

  getSnapshot(id: string): SongHistorySnapshot | null {
    const row = this.getRow(id);
    return row ? this.resolve(row) : null;
  }

  /** Every snapshot of a song with its text, oldest first -- for exporting the whole record. */
  getAllSnapshots(songId: string): SongHistorySnapshot[] {
    const rows = this.queryRows(
      `SELECT ${ENTRY_COLUMNS}, manifest FROM song_history WHERE song_id = ? ORDER BY created_at, rowid`,
      songId
    );
    return rows.map((row) => this.resolve(row));
  }

  // ---- capturing ---------------------------------------------------------------------

  /** Reads the song's current state, storing each section's text as a blob if it is new. */
  private readCurrentManifest(songId: string): HistoryManifest | null {
    const song = this.db.prepare(`SELECT title FROM songs WHERE id = ?`).get(songId) as { title: string } | undefined;
    if (!song) return null;

    // Latest version per part (the one being edited) -- highest version_number wins.
    const latest = new Map<string, { versionNumber: number; lines: string[]; rhymeScheme: string | null }>();
    const versionRows = this.db
      .prepare(
        `SELECT pv.part_id AS partId, pv.version_number AS versionNumber, pv.lines AS lines, pv.rhyme_scheme AS rhymeScheme
         FROM part_versions pv JOIN parts p ON p.id = pv.part_id
         WHERE p.song_id = ?`
      )
      .all(songId) as unknown as { partId: string; versionNumber: number; lines: string; rhymeScheme: string | null }[];
    for (const row of versionRows) {
      const existing = latest.get(row.partId);
      if (!existing || row.versionNumber > existing.versionNumber) {
        latest.set(row.partId, {
          versionNumber: Number(row.versionNumber),
          lines: JSON.parse(row.lines),
          rhymeScheme: row.rhymeScheme,
        });
      }
    }

    const placementRows = this.db
      .prepare(
        `SELECT pl.part_id AS partId, p.part_type AS partType, p.label AS label, p.no_lyrics AS noLyrics, p.direction AS direction
         FROM part_placements pl JOIN parts p ON p.id = pl.part_id
         WHERE pl.song_id = ? ORDER BY pl.order_index`
      )
      .all(songId) as unknown as {
      partId: string;
      partType: string;
      label: string;
      noLyrics: number;
      direction: string | null;
    }[];

    const sections: HistoryManifestSection[] = [];
    const insertBlob = this.db.prepare(`INSERT OR IGNORE INTO history_blobs (song_id, hash, content) VALUES (?, ?, ?)`);
    for (const row of placementRows) {
      const version = latest.get(row.partId);
      const content = blobContent(version?.lines ?? [], version?.rhymeScheme ?? null);
      const hash = blobHash(content);
      insertBlob.run(songId, hash, content);
      sections.push({
        partId: row.partId,
        partType: row.partType,
        customLabel: row.partType === 'custom' ? row.label : null,
        noLyrics: !!row.noLyrics,
        direction: row.direction ?? '',
        versionNumber: version?.versionNumber ?? 0,
        blob: hash,
      });
    }

    return { title: song.title, sections };
  }

  /**
   * Snapshots the song as it is right now. Does nothing (and writes nothing) when the song is
   * identical to its latest snapshot, unless this is a milestone the writer asked for.
   */
  record(
    songId: string,
    kind: SongHistoryKind = 'auto',
    label = '',
    summaryOverride?: string
  ): SongHistoryEntry | null {
    return transaction(this.db, () => {
      const manifest = this.readCurrentManifest(songId);
      if (!manifest) return null;
      const manifestJson = packManifest(manifest);

      const prevRow = this.latestRow(songId);
      if (prevRow && prevRow.manifest === manifestJson && kind !== 'milestone') return null;

      const blobs = this.loadBlobs(songId, manifest.sections.map((s) => s.blob));
      const next = {
        title: manifest.title,
        sections: manifest.sections.map((s) => ({
          ...s,
          lines: blobs.get(s.blob)?.lines ?? [],
          rhymeScheme: blobs.get(s.blob)?.rhymeScheme ?? null,
        })),
      };

      const prev = prevRow ? this.resolve(prevRow) : null;
      const unchanged = !!prevRow && prevRow.manifest === manifestJson;
      const summary = summaryOverride ?? (unchanged ? 'Milestone' : describeChange(prev, next));
      const { lineCount, wordCount } = countLyrics(next.sections);

      const id = uuidv4();
      const createdAt = new Date().toISOString();
      const prevHash = prevRow?.hash ?? '';
      const hash = chainHash(prevHash, createdAt, kind, label, manifestJson);

      this.db
        .prepare(
          `INSERT INTO song_history
             (id, song_id, created_at, kind, label, summary, manifest, section_count, line_count, word_count, hash, prev_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, songId, createdAt, kind, label, summary, manifestJson, manifest.sections.length, lineCount, wordCount, hash, prevHash);

      return { id, songId, createdAt, kind, label, summary, sectionCount: manifest.sections.length, lineCount, wordCount, hash };
    });
  }

  /** A song that predates history (or was just created) gets a baseline snapshot, so the first
   * real change has something to be compared with. */
  ensureBaseline(songId: string): void {
    const has = this.db.prepare(`SELECT 1 AS x FROM song_history WHERE song_id = ? LIMIT 1`).get(songId);
    if (!has) this.record(songId, 'auto');
  }

  /**
   * Called after every keystroke-driven save. Coalesces them: at most one capture is ever
   * scheduled per song, and captures are spaced out, so heavy typing costs one small
   * snapshot a minute rather than a write per autosave.
   */
  noteEdit(songId: string): void {
    if (this.editTimers.has(songId)) return;
    const sinceLast = Date.now() - (this.lastEditCaptureAt.get(songId) ?? 0);
    const delay = Math.max(EDIT_CAPTURE_DELAY_MS, EDIT_MIN_INTERVAL_MS - sinceLast);
    const timer = setTimeout(() => {
      this.editTimers.delete(songId);
      this.lastEditCaptureAt.set(songId, Date.now());
      try {
        this.record(songId, 'auto');
      } catch (err) {
        console.error('Failed to record song history:', err);
      }
    }, delay);
    this.editTimers.set(songId, timer);
  }

  /** Captures anything still waiting on a timer (app quitting, song being left). */
  flush(songId?: string): void {
    for (const [id, timer] of [...this.editTimers]) {
      if (songId && id !== songId) continue;
      clearTimeout(timer);
      this.editTimers.delete(id);
      try {
        this.record(id, 'auto');
      } catch (err) {
        console.error('Failed to record song history:', err);
      }
    }
  }

  deleteForSong(songId: string): void {
    const timer = this.editTimers.get(songId);
    if (timer) clearTimeout(timer);
    this.editTimers.delete(songId);
    this.lastEditCaptureAt.delete(songId);
    transaction(this.db, () => {
      this.db.prepare(`DELETE FROM song_history WHERE song_id = ?`).run(songId);
      this.db.prepare(`DELETE FROM history_blobs WHERE song_id = ?`).run(songId);
    });
  }

  // ---- looking up which song an id belongs to (so IPC handlers can record the right one) ----

  private scalar(sql: string, id: string): string | null {
    const row = this.db.prepare(sql).get(id) as { v: string } | undefined;
    return row ? row.v : null;
  }

  songIdForPart(partId: string): string | null {
    return this.scalar(`SELECT song_id AS v FROM parts WHERE id = ?`, partId);
  }

  songIdForPlacement(placementId: string): string | null {
    return this.scalar(`SELECT song_id AS v FROM part_placements WHERE id = ?`, placementId);
  }

  songIdForVersion(versionId: string): string | null {
    return this.scalar(
      `SELECT p.song_id AS v FROM part_versions pv JOIN parts p ON p.id = pv.part_id WHERE pv.id = ?`,
      versionId
    );
  }

  // ---- integrity ---------------------------------------------------------------------

  verify(songId: string): SongHistoryVerification {
    const rows = this.queryRows(
      `SELECT ${ENTRY_COLUMNS}, manifest FROM song_history WHERE song_id = ? ORDER BY created_at, rowid`,
      songId
    );

    // Blobs must still hash to the address they're stored under.
    const badBlobs = new Set<string>();
    const blobRows = this.db
      .prepare(`SELECT hash, content FROM history_blobs WHERE song_id = ?`)
      .all(songId) as unknown as { hash: string; content: string }[];
    for (const blob of blobRows) {
      if (blobHash(blob.content) !== blob.hash) badBlobs.add(blob.hash);
    }

    let prevHash = '';
    for (const row of rows) {
      const manifestJson = row.manifest!;
      const expected = chainHash(prevHash, row.createdAt, row.kind, row.label, manifestJson);
      const usesBadBlob = badBlobs.size > 0 && unpackManifest(manifestJson).sections.some((s) => badBlobs.has(s.blob));
      if (row.prevHash !== prevHash || row.hash !== expected || usesBadBlob) {
        return { ok: false, entryCount: rows.length, brokenAtId: row.id };
      }
      prevHash = row.hash;
    }
    return { ok: true, entryCount: rows.length, brokenAtId: null };
  }

  // ---- restoring ---------------------------------------------------------------------

  /**
   * Makes the song match an earlier snapshot. Nothing is lost: the current state is
   * snapshotted first, and the restore itself becomes a new history entry (history is never
   * rewritten). Parts the snapshot lacks are removed from the song, parts it has that were
   * since deleted are recreated, and each section's latest version takes the snapshot's text.
   * The rewrite is one transaction, so a failure leaves the song as it was.
   */
  restore(historyId: string): SongHistoryEntry | null {
    const target = this.getSnapshot(historyId);
    if (!target) throw new Error(`History entry ${historyId} not found`);
    const songId = target.songId;

    this.record(songId, 'auto', '', 'Saved before restoring an earlier snapshot');

    transaction(this.db, () => {
      const now = new Date().toISOString();
      this.db.prepare(`UPDATE songs SET title = ?, updated_at = ? WHERE id = ?`).run(target.title, now, songId);

      const existingIds = new Set(
        (this.db.prepare(`SELECT id FROM parts WHERE song_id = ?`).all(songId) as unknown as { id: string }[]).map(
          (r) => r.id
        )
      );

      const updatePart = this.db.prepare(
        `UPDATE parts SET label = ?, no_lyrics = ?, direction = ?, updated_at = ? WHERE id = ?`
      );
      const insertPart = this.db.prepare(
        `INSERT INTO parts (id, song_id, part_type, label, no_lyrics, direction, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const latestVersion = this.db.prepare(
        `SELECT id FROM part_versions WHERE part_id = ? ORDER BY version_number DESC LIMIT 1`
      );
      const updateVersion = this.db.prepare(
        `UPDATE part_versions SET lines = ?, rhyme_scheme = ?, updated_at = ? WHERE id = ?`
      );
      const insertVersion = this.db.prepare(
        `INSERT INTO part_versions (id, part_id, version_number, lines, rhyme_scheme, is_active, created_at, updated_at)
         VALUES (?, ?, 1, ?, ?, 1, ?, ?)`
      );

      const restoredIds = new Set<string>();
      for (const section of target.sections) {
        if (restoredIds.has(section.partId)) continue;
        restoredIds.add(section.partId);
        const label = section.partType === 'custom' ? section.customLabel?.trim() || 'Untitled' : '';
        const noLyrics = section.noLyrics ? 1 : 0;

        if (existingIds.has(section.partId)) {
          updatePart.run(label, noLyrics, section.direction, now, section.partId);
        } else {
          insertPart.run(section.partId, songId, section.partType, label, noLyrics, section.direction, now, now);
        }

        const linesJson = JSON.stringify(section.lines);
        const latest = latestVersion.get(section.partId) as { id: string } | undefined;
        if (latest) {
          updateVersion.run(linesJson, section.rhymeScheme, now, latest.id);
        } else {
          insertVersion.run(uuidv4(), section.partId, linesJson, section.rhymeScheme, now, now);
        }
      }

      // Arrangement: rebuilt wholesale from the snapshot's order.
      this.db.prepare(`DELETE FROM part_placements WHERE song_id = ?`).run(songId);
      const insertPlacement = this.db.prepare(
        `INSERT INTO part_placements (id, song_id, part_id, order_index, created_at) VALUES (?, ?, ?, ?, ?)`
      );
      target.sections.forEach((section, index) => {
        insertPlacement.run(uuidv4(), songId, section.partId, index, now);
      });

      // Parts that aren't in the snapshot leave the song (their text stays in the history).
      for (const partId of existingIds) {
        if (restoredIds.has(partId)) continue;
        this.db.prepare(`DELETE FROM part_versions WHERE part_id = ?`).run(partId);
        this.db.prepare(`DELETE FROM parts WHERE id = ?`).run(partId);
      }
    });

    const when = new Date(target.createdAt).toLocaleString();
    return this.record(songId, 'restore', '', `Restored the snapshot from ${when}`);
  }
}
