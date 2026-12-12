import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { closeDatabase, initDatabase } from './schema';
import { SongService } from './songService';
import { PartService } from './partService';
import { PartPlacementService } from './partPlacementService';
import { PartVersionService } from './partVersionService';
import { SongHistoryService } from './songHistoryService';
import { buildHistoryExport } from '../../shared/utils/songHistoryExport';

let dir: string;
let db: DatabaseSync;
let songs: SongService;
let parts: PartService;
let placements: PartPlacementService;
let versions: PartVersionService;
let history: SongHistoryService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trackdraft-history-'));
  db = initDatabase(path.join(dir, 'trackdraft.db'));
  songs = new SongService(db);
  parts = new PartService(db);
  placements = new PartPlacementService(db);
  versions = new PartVersionService(db);
  history = new SongHistoryService(db);
});

afterEach(() => {
  closeDatabase(db);
  fs.rmSync(dir, { recursive: true, force: true });
});

function count(table: string, where = '1=1'): number {
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n);
}

function addPart(songId: string, partType: 'verse' | 'chorus', lines: string[], at: number) {
  const part = parts.createPart({ songId, partType });
  const version = versions.createVersion({ partId: part.id, lines });
  placements.createPlacement({ songId, partId: part.id }, at);
  return { part, version };
}

test('records a change once, skips identical state, and describes what changed', () => {
  const song = songs.createSong({ title: 'Test Song' });
  assert.equal(history.record(song.id)!.summary, 'Song created');
  assert.equal(history.record(song.id), null, 'identical state is not recorded again');

  const part = parts.createPart({ songId: song.id, partType: 'verse' });
  const version = versions.createVersion({ partId: part.id, lines: [] });
  assert.equal(history.record(song.id), null, 'a part that is not placed does not change the song');

  placements.createPlacement({ songId: song.id, partId: part.id }, 0);
  assert.equal(history.record(song.id)!.summary, 'Added Verse');

  versions.updateVersionText(version.id, ['Hello darkness', 'my old friend']);
  assert.match(history.record(song.id)!.summary, /^Edited Verse \(\+2 lines\)$/);

  songs.updateSong(song.id, { title: 'Renamed' });
  assert.match(history.record(song.id)!.summary, /Renamed song to "Renamed"/);

  const dup = versions.duplicateVersion(version.id);
  assert.match(history.record(song.id)!.summary, new RegExp(`New version of Verse \\(v${dup.versionNumber}\\)`));
});

test('section text is stored once per distinct content, not once per snapshot', () => {
  const song = songs.createSong({ title: 'Dedupe' });
  history.record(song.id);
  const verse = addPart(song.id, 'verse', ['one'], 0);
  addPart(song.id, 'chorus', ['la la la'], 1);
  history.record(song.id);

  for (let i = 0; i < 5; i++) {
    versions.updateVersionText(verse.version.id, ['one', `edit ${i}`]);
    history.record(song.id);
  }
  const entries = history.list(song.id);
  const blobs = count('history_blobs', `song_id = '${song.id}'`);
  assert.equal(entries.length, 7);
  // 1 chorus blob + 1 initial verse blob + 5 edited verse blobs (+1 empty verse before text)
  assert.ok(blobs <= 8, `expected shared blobs, got ${blobs}`);
  assert.ok(blobs < entries.length * 2);
});

test('typing is coalesced: many edits schedule a single capture', () => {
  const song = songs.createSong({ title: 'Typing' });
  for (let i = 0; i < 200; i++) history.noteEdit(song.id);
  assert.equal((history as any).editTimers.size, 1);
  history.flush();
  assert.equal((history as any).editTimers.size, 0);
});

test('restore rebuilds the song from a snapshot, keeps history, and is itself recorded', () => {
  const song = songs.createSong({ title: 'Test Song' });
  history.record(song.id);
  const verse = addPart(song.id, 'verse', ['first line'], 0);
  const chorus = addPart(song.id, 'chorus', ['la la la'], 1);
  placements.createPlacement({ songId: song.id, partId: chorus.part.id }, 2); // repeat
  history.record(song.id);
  const milestone = history.record(song.id, 'milestone', 'First draft')!;
  assert.equal(milestone.kind, 'milestone');

  // Move on: edit the verse, drop the chorus entirely, rename.
  versions.updateVersionText(verse.version.id, ['first line', 'second line']);
  songs.updateSong(song.id, { title: 'Renamed' });
  for (const p of placements.getPlacementsBySong(song.id).filter((p) => p.partId === chorus.part.id)) {
    placements.deletePlacement(p.id);
  }
  history.record(song.id);
  assert.equal(parts.getPartsBySong(song.id).length, 1);

  const restored = history.restore(milestone.id)!;
  assert.equal(restored.kind, 'restore');
  assert.equal(songs.getSongById(song.id)!.title, 'Test Song');
  assert.equal(placements.getPlacementsBySong(song.id).length, 3, 'verse + chorus twice');
  assert.equal(parts.getPartsBySong(song.id).length, 2, 'deleted chorus part is recreated');
  assert.deepEqual(versions.getVersionsByPart(verse.part.id).at(-1)!.lines, ['first line']);
  assert.deepEqual(versions.getVersionsByPart(chorus.part.id).at(-1)!.lines, ['la la la']);

  // The state before the restore is still in the timeline.
  const summaries = history.list(song.id).map((e) => e.summary);
  assert.ok(summaries.some((s) => s.startsWith('Restored the snapshot')));
  assert.ok(history.verify(song.id).ok);
});

test('the hash chain detects edited history and edited text', () => {
  const song = songs.createSong({ title: 'Chain' });
  history.record(song.id);
  const verse = addPart(song.id, 'verse', ['real line'], 0);
  history.record(song.id);
  assert.deepEqual(history.verify(song.id), { ok: true, entryCount: 2, brokenAtId: null });

  // Tampering with a stored text blob.
  const snapshot = history.getAllSnapshots(song.id).at(-1)!;
  db.prepare(`UPDATE history_blobs SET content = ? WHERE song_id = ? AND hash = ?`).run(
    '{"lines":["forged"],"rhymeScheme":null}',
    song.id,
    snapshot.sections[0].blob
  );
  assert.equal(history.verify(song.id).ok, false);
  assert.ok(verse.version.id);
});

test('altering an entry breaks the chain at that entry', () => {
  const song = songs.createSong({ title: 'Chain 2' });
  history.record(song.id);
  addPart(song.id, 'verse', ['a'], 0);
  const second = history.record(song.id, 'milestone', 'keep')!;
  addPart(song.id, 'chorus', ['b'], 1);
  history.record(song.id);

  db.prepare(`UPDATE song_history SET label = 'changed afterwards' WHERE id = ?`).run(second.id);
  const result = history.verify(song.id);
  assert.equal(result.ok, false);
  assert.equal(result.brokenAtId, second.id);
});

test('the writing-record export lists the final lyrics and every snapshot', () => {
  const song = songs.createSong({ title: 'Exported' });
  history.record(song.id);
  const verse = addPart(song.id, 'verse', ['one'], 0);
  history.record(song.id);
  versions.updateVersionText(verse.version.id, ['one', 'two']);
  history.record(song.id, 'milestone', 'two lines');

  const md = buildHistoryExport('Exported', history.getAllSnapshots(song.id), history.verify(song.id));
  assert.match(md, /# Exported — writing record/);
  assert.match(md, /## Final lyrics/);
  assert.match(md, /Chain check: intact/);
  assert.match(md, /\+ two/);
  assert.match(md, /milestone/);
});

test('deleting a song removes its history and blobs', () => {
  const song = songs.createSong({ title: 'Doomed' });
  history.record(song.id);
  addPart(song.id, 'verse', ['x'], 0);
  history.record(song.id);
  assert.ok(count('song_history') > 0 && count('history_blobs') > 0);

  history.deleteForSong(song.id);
  songs.deleteSong(song.id);
  assert.equal(count('song_history'), 0);
  assert.equal(count('history_blobs'), 0);
});

test('a song with no history gets a baseline snapshot when its history is first listed', () => {
  const song = songs.createSong({ title: 'Old song' });
  addPart(song.id, 'verse', ['already here'], 0);
  assert.equal(count('song_history'), 0);
  const entries = history.list(song.id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].summary, 'First snapshot');
});
