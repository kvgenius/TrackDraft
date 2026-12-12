import { SongHistorySnapshot, SongHistoryVerification } from '../types/songHistory';
import { diffSnapshots, snapshotText } from './songHistory';

function formatStamp(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * A readable "how this song was written" record: the final lyrics, then every snapshot in
 * order with what changed (added / removed lines per section) and its chain hash.
 * `snapshots` must be oldest-first.
 */
export function buildHistoryExport(
  title: string,
  snapshots: SongHistorySnapshot[],
  verification: SongHistoryVerification,
  exportedAt: Date = new Date()
): string {
  const out: string[] = [];
  const milestones = snapshots.filter((s) => s.kind === 'milestone').length;
  const first = snapshots[0];
  const last = snapshots[snapshots.length - 1];

  out.push(`# ${title} — writing record`, '');
  out.push(`Exported from TrackDraft on ${formatStamp(exportedAt.toISOString())}.`, '');
  if (first && last) {
    out.push(`- First snapshot: ${formatStamp(first.createdAt)}`);
    out.push(`- Latest snapshot: ${formatStamp(last.createdAt)}`);
    out.push(`- Snapshots: ${snapshots.length}${milestones ? ` (${milestones} milestone${milestones === 1 ? '' : 's'})` : ''}`);
    out.push(`- Chain head: \`${last.hash}\``);
  }
  out.push(
    `- Chain check: ${
      verification.ok ? 'intact' : `BROKEN at entry ${verification.brokenAtId ?? 'unknown'} -- the history was altered after it was recorded`
    }`
  );
  out.push(
    '',
    'Each snapshot records the whole song as it stood at that moment. Every entry carries a hash',
    "covering its content and the previous entry's hash, so editing or removing an earlier entry",
    'afterwards is detectable. The chain is kept on the writer\'s own machine.',
    ''
  );

  if (last) {
    out.push('## Final lyrics', '', '```', snapshotText(last), '```', '');
  }

  out.push('## Timeline', '');
  snapshots.forEach((snapshot, index) => {
    const prev = index > 0 ? snapshots[index - 1] : null;
    const tag = snapshot.kind === 'milestone' ? ' — milestone' : snapshot.kind === 'restore' ? ' — restore' : '';
    out.push(`### ${formatStamp(snapshot.createdAt)}${tag}`, '');
    if (snapshot.label) out.push(`> ${snapshot.label}`, '');
    out.push(`${snapshot.summary} · ${snapshot.lineCount} lines, ${snapshot.wordCount} words · \`${snapshot.hash.slice(0, 12)}\``, '');

    if (!prev) {
      if (snapshot.sections.length > 0) out.push('```', snapshotText(snapshot), '```', '');
      return;
    }
    const diff = diffSnapshots(prev, snapshot);
    const blocks: string[] = [];
    for (const section of diff.sections) {
      if (section.status === 'unchanged' || section.status === 'repeat') continue;
      const changed = section.lines.filter((l) => l.type !== 'unchanged' && l.text.trim());
      if (changed.length === 0 && section.status === 'changed') continue;
      blocks.push(`[${section.label.toUpperCase()}]${section.status === 'added' ? ' (new)' : section.status === 'removed' ? ' (removed)' : ''}`);
      for (const line of changed) blocks.push(`${line.type === 'added' ? '+' : '-'} ${line.text}`);
    }
    if (blocks.length > 0) out.push('```diff', ...blocks, '```', '');
  });

  return out.join('\n');
}
