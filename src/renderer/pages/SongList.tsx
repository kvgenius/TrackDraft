import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Song, SongStatus, SONG_STATUS_LABELS } from '../../shared/types/song';
import { usePrivacy } from '../context/PrivacyContext';
import EyeIcon from '../components/EyeIcon';

type StatusFilter = 'all' | SongStatus;
const FILTER_KEY = 'trackdraft.songStatusFilter';
const FILTERS: StatusFilter[] = ['all', 'in_progress', 'finished'];

function readFilter(): StatusFilter {
  try {
    const saved = localStorage.getItem(FILTER_KEY);
    return FILTERS.includes(saved as StatusFilter) ? (saved as StatusFilter) : 'all';
  } catch {
    return 'all';
  }
}

export default function SongList() {
  const { showHidden } = usePrivacy();
  const [songs, setSongs] = useState<Song[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [loading, setLoading] = useState(true);
  // Remembered, so coming back from a song (the back button) lands on the same list.
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(readFilter);

  function chooseFilter(filter: StatusFilter) {
    setStatusFilter(filter);
    try {
      localStorage.setItem(FILTER_KEY, filter);
    } catch {
      /* the filter just won't be remembered */
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function load() {
    setLoading(true);
    setSongs(await window.electronAPI.songs.getAll());
    setLoading(false);
  }

  async function handleCreate() {
    const title = newTitle.trim();
    if (!title) return;
    await window.electronAPI.songs.create({ title });
    setNewTitle('');
    await load();
  }

  async function handleToggleHidden(song: Song) {
    const updated = await window.electronAPI.songs.setHidden(song.id, !song.isHidden);
    setSongs((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  }

  async function handleToggleStatus(song: Song) {
    const next: SongStatus = song.status === 'finished' ? 'in_progress' : 'finished';
    const updated = await window.electronAPI.songs.setStatus(song.id, next);
    setSongs((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  }

  async function handleDelete(id: string) {
    if (!confirm('Delete this song and all its parts/versions? This cannot be undone.')) return;
    await window.electronAPI.songs.delete(id);
    await load();
  }

  // Privacy screen: hidden songs simply aren't listed until the topbar eye reveals them.
  const privacyVisible = songs.filter((song) => showHidden || !song.isHidden);
  const visibleSongs = privacyVisible.filter((song) => statusFilter === 'all' || song.status === statusFilter);
  const countFor = (filter: StatusFilter) =>
    filter === 'all' ? privacyVisible.length : privacyVisible.filter((s) => s.status === filter).length;

  return (
    <div>
      <div className="page-header page-header-hero">
        <img src={`${import.meta.env.BASE_URL}logo.png`} alt="TrackDraft" className="hero-logo" />
        <h1>Songs</h1>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
            placeholder="New song title"
            style={{ flex: 1 }}
          />
          <button className="btn btn-primary" onClick={handleCreate}>
            Create Song
          </button>
          <Link to="/import" className="btn" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>
            Import Lyrics…
          </Link>
        </div>
      </div>

      <div className="status-filter" role="group" aria-label="Filter songs by status">
        {FILTERS.map((filter) => (
          <button
            key={filter}
            type="button"
            className={`status-filter-btn${statusFilter === filter ? ' active' : ''}`}
            aria-pressed={statusFilter === filter}
            onClick={() => chooseFilter(filter)}
          >
            {filter === 'all' ? 'All' : SONG_STATUS_LABELS[filter]} <span className="status-filter-count">{countFor(filter)}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <div className="text-muted">Loading…</div>
      ) : visibleSongs.length === 0 ? (
        <div className="text-muted">
          {privacyVisible.length === 0
            ? 'No songs yet -- create one above.'
            : `No ${statusFilter === 'all' ? '' : SONG_STATUS_LABELS[statusFilter as SongStatus].toLowerCase() + ' '}songs.`}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {visibleSongs.map((song) => (
            <div
              key={song.id}
              className="card"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                opacity: song.isHidden ? 0.6 : 1,
              }}
            >
              <Link to={`/songs/${song.id}`} style={{ fontWeight: 600, textDecoration: 'none', color: 'inherit' }}>
                {song.title}
              </Link>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className={`status-badge ${song.status}`}
                  title={song.status === 'finished' ? 'Finished -- click to mark in progress' : 'In progress -- click to mark finished'}
                  onClick={() => void handleToggleStatus(song)}
                >
                  {SONG_STATUS_LABELS[song.status]}
                </button>
                <button
                  type="button"
                  className="song-hide-toggle"
                  title={song.isHidden ? 'Unhide song' : 'Hide song'}
                  aria-label={song.isHidden ? `Unhide ${song.title}` : `Hide ${song.title}`}
                  onClick={() => void handleToggleHidden(song)}
                >
                  <EyeIcon open={!song.isHidden} size={16} />
                </button>
                <button className="btn btn-danger" onClick={() => handleDelete(song.id)}>
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
