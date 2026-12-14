import { app, BrowserWindow, ipcMain, dialog, session, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import * as path from 'path';
import * as fs from 'fs';
import { initDatabase, closeDatabase } from './database/schema';
import { sqlJsBackupPath } from './database/sqlJsMigration';
import {
  pinUserDataPath,
  getConfiguredDbPath,
  getEffectiveDbPath,
  getDefaultDbPath,
  isUsingDefaultLocation,
  setDbPath,
  resetToDefaultDbPath,
} from './dbLocation';
import { SongService } from './database/songService';
import { PartService } from './database/partService';
import { PartPlacementService } from './database/partPlacementService';
import { PartVersionService } from './database/partVersionService';
import { SongTakeService } from './database/songTakeService';
import { SoundPresetService } from './database/soundPresetService';
import { SongHistoryService } from './database/songHistoryService';
import { buildHistoryExport } from '../shared/utils/songHistoryExport';
import { CreateSoundPresetInput } from '../shared/types/soundPreset';
import { registerTakesIpc } from './ai/takesIpc';
import { CreateSongInput, SongStatus, UpdateSongInput } from '../shared/types/song';
import { CreatePartInput, UpdatePartInput } from '../shared/types/part';
import { CreatePlacementInput } from '../shared/types/partPlacement';
import { CreatePartVersionInput } from '../shared/types/partVersion';
import { AiSettings } from '../shared/types/ai';
import { GenerateSongOptions } from '../shared/types/songTake';
import { DatabaseSync } from 'node:sqlite';
import {
  clearClaudeApiKey,
  getAiSettings,
  hasClaudeApiKey,
  setAiSettings,
  setClaudeApiKey,
} from './ai/aiConfig';
import { listOllamaModels } from './ai/ollamaProvider';
import {
  assist,
  reorderForRhymeScheme,
  splitLyricsIntoSections,
  suggestRhymeScheme,
  testConnection,
} from './ai/aiService';
import { importSong } from './database/songImportService';
import { ImportSongInput } from '../shared/utils/songImport';
import { clearAiLog, getAiLog } from './ai/aiLog';
import {
  deleteTake,
  deleteTakesForSong,
  generateSong,
  getActiveGeneration,
  getTakeAudio,
  testMusicConnection,
} from './ai/songGeneration';
import {
  ensureAceStepServer,
  getAceStepServerStatus,
  looksLikeAceStepDir,
  stopAceStepServer,
} from './ai/aceStepServer';
import { setupApplicationMenu, attachContextMenu } from './menu';

pinUserDataPath();
app.setName('trackdraft');

// Guards against a real race: if a second launch attempt's 'second-instance'
// event lands while this process is still starting up (opening, and on the
// first launch after an update migrating, the database takes a moment), the handler below would see
// mainWindow as still null and create a *second* window ahead of the real
// startup flow -- one whose renderer calls the API before
// registerIPCHandlers() has run, permanently stuck showing "No handler
// registered" / default values, even though the database itself is
// completely fine. Only act on second-instance once startup has finished.
let appInitialized = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  // app.quit() has been observed leaving this process alive for hours
  // instead of exiting (the loser of the lock never reaches 'ready', so
  // there's no window/before-quit lifecycle to fall back on) -- force it.
  setTimeout(() => process.exit(0), 1000);
} else {
  app.on('second-instance', () => {
    if (!appInitialized) return;
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });
}

let mainWindow: BrowserWindow | null = null;
let db: DatabaseSync | null = null;
let songService: SongService;
let partService: PartService;
let partPlacementService: PartPlacementService;
let partVersionService: PartVersionService;
let songTakeService: SongTakeService;
let soundPresetService: SoundPresetService;
let songHistoryService: SongHistoryService;

/** History capture must never get in the way of an edit: a failure is logged, not thrown. */
function recordHistory(songId: string | null | undefined): void {
  if (!songId) return;
  try {
    songHistoryService.record(songId);
  } catch (err) {
    console.error('Failed to record song history:', err);
  }
}

function noteHistoryEdit(songId: string | null | undefined): void {
  if (!songId) return;
  try {
    songHistoryService.noteEdit(songId);
  } catch (err) {
    console.error('Failed to schedule song history:', err);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1300,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    icon: path.join(__dirname, '../../../assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      // Red squiggles + right-click suggestions (the context menu is in menu.ts).
      spellcheck: true,
    },
    titleBarStyle: 'default',
    backgroundColor: '#f5f5f5',
  });

  if (!app.isPackaged) {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  attachContextMenu(mainWindow);
}

function setupAutoUpdater() {
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-downloaded', (info) => {
    dialog
      .showMessageBox(mainWindow!, {
        type: 'info',
        title: 'Update ready',
        message: `TrackDraft ${info.version} has been downloaded.`,
        detail: 'Restart now to install it, or it will install automatically the next time you quit.',
        buttons: ['Restart Now', 'Later'],
        defaultId: 0,
        cancelId: 1,
      })
      .then((result) => {
        if (result.response === 0) {
          autoUpdater.quitAndInstall();
        }
      });
  });

  autoUpdater.on('error', (err) => {
    console.error('Auto-update error:', err);
  });

  autoUpdater.checkForUpdates().catch((err) => {
    console.error('Failed to check for updates:', err);
  });
}

interface UpdateCheckResult {
  status: 'available' | 'not-available' | 'error' | 'unsupported';
  version?: string;
  message?: string;
}

function checkForUpdatesNow(): Promise<UpdateCheckResult> {
  if (!app.isPackaged) {
    return Promise.resolve({ status: 'unsupported' });
  }

  return new Promise((resolve) => {
    const cleanup = () => {
      autoUpdater.removeListener('update-available', onAvailable);
      autoUpdater.removeListener('update-not-available', onNotAvailable);
      autoUpdater.removeListener('error', onError);
    };
    const onAvailable = (info: { version: string }) => {
      cleanup();
      resolve({ status: 'available', version: info.version });
    };
    const onNotAvailable = () => {
      cleanup();
      resolve({ status: 'not-available' });
    };
    const onError = (err: Error) => {
      cleanup();
      const message = err?.message ?? String(err);
      resolve({
        status: 'error',
        message: message.includes('Cannot find latest')
          ? 'A new version may still be uploading -- try again in a few minutes.'
          : message,
      });
    };

    autoUpdater.once('update-available', onAvailable);
    autoUpdater.once('update-not-available', onNotAvailable);
    autoUpdater.once('error', onError);
    autoUpdater.checkForUpdates().catch(onError);
  });
}

app.whenReady().then(async () => {
  // Belt-and-suspenders: this callback is registered unconditionally above,
  // so make it explicit that the process which lost the single-instance
  // lock must never touch the database, even if 'ready' somehow still
  // fires for it before app.quit()/process.exit() take effect.
  if (!gotLock) return;

  const configuredDbPath = getConfiguredDbPath();
  if (configuredDbPath && !fs.existsSync(configuredDbPath)) {
    const result = await dialog.showMessageBox({
      type: 'error',
      title: 'Database not found',
      message: "TrackDraft can't find your configured database file.",
      detail: `Expected it at:\n${configuredDbPath}\n\nThis can happen if a drive is disconnected or a synced folder hasn't loaded yet. Reconnect it and relaunch, or switch back to the default location.`,
      buttons: ['Quit', 'Use Default Location'],
      defaultId: 0,
      cancelId: 0,
    });
    if (result.response === 1) {
      resetToDefaultDbPath();
      app.relaunch();
    }
    app.exit();
    return;
  }

  session.defaultSession.setSpellCheckerLanguages(['en-US']);

  const dbPath = getEffectiveDbPath();
  try {
    db = initDatabase(dbPath);
  } catch (err) {
    // Never fall through to an empty database: that would look like all songs were lost, and
    // the next save would bury the real file's problem. The original is left as it was.
    const backupPath = sqlJsBackupPath(dbPath);
    const backupNote = fs.existsSync(backupPath)
      ? `\n\nA backup copy made before the update is at:\n${backupPath}`
      : '';
    dialog.showMessageBoxSync({
      type: 'error',
      title: 'Database could not be updated',
      message: "TrackDraft couldn't update your database, so it will close without changing anything.",
      detail:
        `Your original file is untouched at:\n${dbPath}${backupNote}\n\n` +
        `Details: ${err instanceof Error ? err.message : String(err)}`,
      buttons: ['Quit'],
      defaultId: 0,
    });
    app.exit(1);
    return;
  }
  songHistoryService = new SongHistoryService(db);
  songService = new SongService(db);
  partService = new PartService(db);
  partPlacementService = new PartPlacementService(db);
  partVersionService = new PartVersionService(db);
  songTakeService = new SongTakeService(db);
  soundPresetService = new SoundPresetService(db);

  registerIPCHandlers();

  setupApplicationMenu();
  createWindow();
  appInitialized = true;
  setupAutoUpdater();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// A server this app started holds several GB of VRAM; don't leave it behind.
app.on('will-quit', () => {
  stopAceStepServer();
  // Capture any typing still waiting on its history timer (app.quit() skips window-all-closed).
  songHistoryService?.flush();
  // Folds the WAL into the main file so the .db on its own is complete.
  closeDatabase();
  db = null;
});

app.on('window-all-closed', () => {
  songHistoryService?.flush();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

function registerIPCHandlers() {
  // Song handlers
  ipcMain.handle('songs:getAll', () => songService.getAllSongs());
  ipcMain.handle('songs:getById', (_, id: string) => songService.getSongById(id));
  ipcMain.handle('songs:create', (_, input: CreateSongInput) => {
    const song = songService.createSong(input);
    recordHistory(song.id); // baseline: "Song created"
    return song;
  });
  ipcMain.handle('songs:update', (_, id: string, input: UpdateSongInput) => {
    const song = songService.updateSong(id, input);
    if (input.title !== undefined) recordHistory(id);
    return song;
  });
  ipcMain.handle('songs:import', (_, input: ImportSongInput) => {
    const song = importSong({ db: db!, songService, partService, partPlacementService, partVersionService }, input);
    try {
      songHistoryService.record(song.id, 'auto', '', 'Imported song');
    } catch (err) {
      console.error('Failed to record song history:', err);
    }
    return song;
  });
  ipcMain.handle('songs:setHidden', (_, id: string, hidden: boolean) => songService.setSongHidden(id, hidden));
  ipcMain.handle('songs:setStatus', (_, id: string, status: SongStatus) => songService.setSongStatus(id, status));
  ipcMain.handle('songs:delete', (_, id: string) => {
    deleteTakesForSong({ songTakeService }, id);
    songHistoryService.deleteForSong(id);
    songService.deleteSong(id);
    return { success: true };
  });

  // Part (content) handlers
  ipcMain.handle('parts:getBySong', (_, songId: string) => partService.getPartsBySong(songId));
  ipcMain.handle('parts:getById', (_, id: string) => partService.getPartById(id));
  ipcMain.handle('parts:create', (_, input: CreatePartInput) => partService.createPart(input));
  ipcMain.handle('parts:update', (_, id: string, input: UpdatePartInput) => {
    const part = partService.updatePart(id, input);
    recordHistory(part.songId);
    return part;
  });
  ipcMain.handle('parts:delete', (_, id: string) => {
    const songId = songHistoryService.songIdForPart(id);
    partService.deletePart(id);
    recordHistory(songId);
    return { success: true };
  });

  // Placement (arrangement) handlers -- where a part appears in the song's top-to-bottom order
  ipcMain.handle('placements:getBySong', (_, songId: string) => partPlacementService.getPlacementsBySong(songId));
  ipcMain.handle('placements:create', (_, input: CreatePlacementInput, atIndex: number) => {
    const placement = partPlacementService.createPlacement(input, atIndex);
    recordHistory(input.songId);
    return placement;
  });
  ipcMain.handle('placements:reorder', (_, songId: string, orderedPlacementIds: string[]) => {
    const placements = partPlacementService.reorderPlacements(songId, orderedPlacementIds);
    recordHistory(songId);
    return placements;
  });
  ipcMain.handle('placements:delete', (_, id: string) => {
    const songId = songHistoryService.songIdForPlacement(id);
    partPlacementService.deletePlacement(id);
    recordHistory(songId);
    return { success: true };
  });

  // Part version handlers
  ipcMain.handle('partVersions:getByPart', (_, partId: string) => partVersionService.getVersionsByPart(partId));
  ipcMain.handle('partVersions:getById', (_, id: string) => partVersionService.getVersionById(id));
  ipcMain.handle('partVersions:getActiveForPart', (_, partId: string) =>
    partVersionService.getActiveVersionForPart(partId)
  );
  ipcMain.handle('partVersions:getActiveForSong', (_, songId: string) =>
    partVersionService.getActiveVersionsForSong(songId)
  );
  ipcMain.handle('partVersions:getLatestForSong', (_, songId: string) =>
    partVersionService.getLatestVersionsForSong(songId)
  );
  ipcMain.handle('partVersions:create', (_, input: CreatePartVersionInput) =>
    partVersionService.createVersion(input)
  );
  ipcMain.handle('partVersions:duplicate', (_, versionId: string) => {
    const created = partVersionService.duplicateVersion(versionId);
    recordHistory(songHistoryService.songIdForVersion(created.id));
    return created;
  });
  // Typing: coalesced by the history service (one small snapshot a minute at most).
  ipcMain.handle('partVersions:updateText', (_, id: string, lines: string[]) => {
    const version = partVersionService.updateVersionText(id, lines);
    noteHistoryEdit(songHistoryService.songIdForVersion(id));
    return version;
  });
  ipcMain.handle('partVersions:updateRhymeScheme', (_, id: string, rhymeScheme: string | null) => {
    const version = partVersionService.updateVersionRhymeScheme(id, rhymeScheme);
    noteHistoryEdit(songHistoryService.songIdForVersion(id));
    return version;
  });
  ipcMain.handle('partVersions:delete', (_, id: string) => {
    const songId = songHistoryService.songIdForVersion(id);
    partVersionService.deleteVersion(id);
    recordHistory(songId);
    return { success: true };
  });

  // Song history: the whole-song record of how a song was written
  ipcMain.handle('songHistory:list', (_, songId: string) => {
    songHistoryService.flush(songId); // so the timeline includes typing that hasn't been captured yet
    return songHistoryService.list(songId);
  });
  ipcMain.handle('songHistory:get', (_, historyId: string) => songHistoryService.getSnapshot(historyId));
  ipcMain.handle('songHistory:verify', (_, songId: string) => songHistoryService.verify(songId));
  ipcMain.handle('songHistory:milestone', (_, songId: string, label: string) => {
    songHistoryService.flush(songId);
    return songHistoryService.record(songId, 'milestone', String(label ?? '').trim().slice(0, 120));
  });
  ipcMain.handle('songHistory:restore', (_, historyId: string) => songHistoryService.restore(historyId));
  ipcMain.handle('songHistory:export', async (_, songId: string) => {
    const song = songService.getSongById(songId);
    if (!song || !mainWindow) return { status: 'cancelled' as const };
    songHistoryService.flush(songId);
    const snapshots = songHistoryService.getAllSnapshots(songId);
    const markdown = buildHistoryExport(song.title, snapshots, songHistoryService.verify(songId));
    const safeName = song.title.replace(/[\\/:*?"<>|]/g, '').trim() || 'song';
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export writing record',
      defaultPath: `${safeName} - writing record.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (result.canceled || !result.filePath) return { status: 'cancelled' as const };
    fs.writeFileSync(result.filePath, markdown, 'utf-8');
    return { status: 'saved' as const, path: result.filePath };
  });

  // Database location handlers
  ipcMain.handle('dbLocation:get', () => {
    const dbPath = getEffectiveDbPath();
    let sizeBytes: number | null = null;
    try {
      sizeBytes = fs.statSync(dbPath).size;
    } catch {
      // Not created yet -- leave null so the UI skips the size instead of showing a bogus one.
    }
    return {
      path: dbPath,
      isDefault: isUsingDefaultLocation(),
      defaultPath: getDefaultDbPath(),
      sizeBytes,
    };
  });

  ipcMain.handle('dbLocation:showInFolder', async () => {
    const dbPath = getEffectiveDbPath();
    if (fs.existsSync(dbPath)) {
      shell.showItemInFolder(dbPath);
    } else {
      const err = await shell.openPath(path.dirname(dbPath));
      if (err) throw new Error(err);
    }
    return { success: true };
  });

  ipcMain.handle('dbLocation:browseExisting', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose an existing TrackDraft database file',
      properties: ['openFile'],
      filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite', 'sqlite3'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('dbLocation:browseNew', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Choose where to store the TrackDraft database',
      defaultPath: 'trackdraft.db',
      filters: [{ name: 'SQLite Database', extensions: ['db'] }],
    });
    return result.canceled ? null : result.filePath ?? null;
  });

  ipcMain.handle('dbLocation:set', (_, newPath: string) => {
    // Checkpoint and close first: recent commits sit in the -wal sidecar, and setDbPath
    // copies only the main file.
    closeDatabase();
    db = null;
    setDbPath(newPath);
    app.relaunch();
    app.exit();
    return { success: true };
  });

  ipcMain.handle('dbLocation:resetToDefault', () => {
    closeDatabase();
    db = null;
    resetToDefaultDbPath();
    app.relaunch();
    app.exit();
    return { success: true };
  });

  // App / update handlers
  ipcMain.handle('app:getVersion', () => app.getVersion());
  ipcMain.handle('updates:check', () => checkForUpdatesNow());

  // AI handlers
  ipcMain.handle('ai:getSettings', () => ({ ...getAiSettings(), hasClaudeKey: hasClaudeApiKey() }));
  ipcMain.handle('ai:setSettings', (_, partial: Partial<AiSettings>) => setAiSettings(partial));
  ipcMain.handle('ai:setClaudeApiKey', (_, key: string) => {
    setClaudeApiKey(key);
    return { success: true };
  });
  ipcMain.handle('ai:clearClaudeApiKey', () => {
    clearClaudeApiKey();
    return { success: true };
  });
  ipcMain.handle('ai:testConnection', () => testConnection());
  ipcMain.handle('ai:listOllamaModels', () => listOllamaModels(getAiSettings().ollamaBaseUrl));
  ipcMain.handle('ai:suggestRhymeScheme', (_, lines: string[]) => suggestRhymeScheme(lines));
  ipcMain.handle('ai:splitLyrics', (_, text: string) => splitLyricsIntoSections(text));
  ipcMain.handle('ai:reorderForRhymeScheme', async (_, lines: string[], rhymeScheme: string) => ({
    lines: await reorderForRhymeScheme(lines, rhymeScheme),
  }));
  ipcMain.handle(
    'ai:assist',
    (_, songId: string, partId: string, instruction: string, rhymeScheme?: string | null) =>
      assist({ partPlacementService, partService, partVersionService }, songId, partId, instruction, rhymeScheme)
  );
  // Music (song audio generation) handlers
  ipcMain.handle('music:testConnection', () => testMusicConnection());
  ipcMain.handle('music:serverStatus', () => getAceStepServerStatus());
  ipcMain.handle('music:startServer', async () => {
    await ensureAceStepServer();
    return getAceStepServerStatus();
  });
  ipcMain.handle('music:stopServer', () => {
    stopAceStepServer();
    return getAceStepServerStatus();
  });
  ipcMain.handle('music:browseServerDir', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose your ACE-Step folder',
      properties: ['openDirectory'],
    });
    if (result.canceled) return null;
    const dir = result.filePaths[0];
    return { path: dir, looksValid: looksLikeAceStepDir(dir) };
  });
  ipcMain.handle('music:generate', (_, songId: string, options?: GenerateSongOptions) =>
    generateSong(
      { songService, partPlacementService, partService, partVersionService, songTakeService },
      songId,
      options
    )
  );
  // Picks a song's sound-alike reference track. Returns the absolute path (stored on the
  // song as-is; the file is read at generation time) or null if cancelled.
  ipcMain.handle('music:browseReferenceAudio', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a reference track',
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle('music:getActive', (_, songId: string) => getActiveGeneration(songId));
  ipcMain.handle('music:getTakes', (_, songId: string) => songTakeService.getTakesBySong(songId));
  ipcMain.handle('music:getTakeAudio', (_, takeId: string) => getTakeAudio({ songTakeService }, takeId));
  ipcMain.handle('music:deleteTake', (_, takeId: string) => {
    deleteTake({ songTakeService }, takeId);
    return { success: true };
  });

  // Sound preset handlers
  ipcMain.handle('presets:getAll', () => soundPresetService.getAll());
  ipcMain.handle('presets:create', (_, input: CreateSoundPresetInput) => soundPresetService.create(input));
  ipcMain.handle('presets:delete', (_, id: string) => {
    soundPresetService.delete(id);
    return { success: true };
  });
  // takes:* (star / rename / notes / export / bulk) -- see ai/takesIpc.ts
  registerTakesIpc({ songService, songTakeService, getWindow: () => mainWindow });

  ipcMain.handle('ai:getLog', () => getAiLog());
  ipcMain.handle('ai:clearLog', () => {
    clearAiLog();
    return { success: true };
  });
}
