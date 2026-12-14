import { Song, SongStatus, CreateSongInput, UpdateSongInput } from '../shared/types/song';
import { Part, CreatePartInput, UpdatePartInput } from '../shared/types/part';
import { PartPlacement, CreatePlacementInput } from '../shared/types/partPlacement';
import { PartVersion, CreatePartVersionInput } from '../shared/types/partVersion';
import { AiLogEntry, AiSettings, AiSettingsWithKeyFlag, AiTestConnectionResult } from '../shared/types/ai';
import { AceStepServerStatus, GenerateSongOptions, SongGenerationStatus, SongTake, SongTakePatch, TakeExportResult } from '../shared/types/songTake';
import { ImportedSection, ImportSongInput } from '../shared/utils/songImport';
import { CreateSoundPresetInput, SoundPreset } from '../shared/types/soundPreset';
import {
  SongHistoryEntry,
  SongHistoryExportResult,
  SongHistorySnapshot,
  SongHistoryVerification,
} from '../shared/types/songHistory';

declare global {
  interface Window {
    electronAPI: {
      songs: {
        getAll: () => Promise<Song[]>;
        getById: (id: string) => Promise<Song | null>;
        create: (input: CreateSongInput) => Promise<Song>;
        update: (id: string, input: UpdateSongInput) => Promise<Song>;
        setHidden: (id: string, hidden: boolean) => Promise<Song>;
        setStatus: (id: string, status: SongStatus) => Promise<Song>;
        delete: (id: string) => Promise<{ success: boolean }>;
        import: (input: ImportSongInput) => Promise<Song>;
      };
      parts: {
        getBySong: (songId: string) => Promise<Part[]>;
        getById: (id: string) => Promise<Part | null>;
        create: (input: CreatePartInput) => Promise<Part>;
        update: (id: string, input: UpdatePartInput) => Promise<Part>;
        delete: (id: string) => Promise<{ success: boolean }>;
      };
      placements: {
        getBySong: (songId: string) => Promise<PartPlacement[]>;
        create: (input: CreatePlacementInput, atIndex: number) => Promise<PartPlacement>;
        reorder: (songId: string, orderedPlacementIds: string[]) => Promise<PartPlacement[]>;
        delete: (id: string) => Promise<{ success: boolean }>;
      };
      partVersions: {
        getByPart: (partId: string) => Promise<PartVersion[]>;
        getById: (id: string) => Promise<PartVersion | null>;
        getActiveForPart: (partId: string) => Promise<PartVersion | null>;
        getActiveForSong: (songId: string) => Promise<PartVersion[]>;
        getLatestForSong: (songId: string) => Promise<PartVersion[]>;
        create: (input: CreatePartVersionInput) => Promise<PartVersion>;
        duplicate: (versionId: string) => Promise<PartVersion>;
        updateText: (id: string, lines: string[]) => Promise<PartVersion>;
        updateRhymeScheme: (id: string, rhymeScheme: string | null) => Promise<PartVersion>;
        delete: (id: string) => Promise<{ success: boolean }>;
      };
      songHistory: {
        list: (songId: string) => Promise<SongHistoryEntry[]>;
        get: (historyId: string) => Promise<SongHistorySnapshot | null>;
        verify: (songId: string) => Promise<SongHistoryVerification>;
        milestone: (songId: string, label: string) => Promise<SongHistoryEntry | null>;
        restore: (historyId: string) => Promise<SongHistoryEntry | null>;
        export: (songId: string) => Promise<SongHistoryExportResult>;
      };
      dbLocation: {
        get: () => Promise<{ path: string; isDefault: boolean; defaultPath: string; sizeBytes: number | null }>;
        browseExisting: () => Promise<string | null>;
        browseNew: () => Promise<string | null>;
        set: (newPath: string) => Promise<{ success: boolean }>;
        resetToDefault: () => Promise<{ success: boolean }>;
        showInFolder: () => Promise<{ success: boolean }>;
      };
      app: {
        getVersion: () => Promise<string>;
      };
      updates: {
        check: () => Promise<{
          status: 'available' | 'not-available' | 'error' | 'unsupported';
          version?: string;
          message?: string;
        }>;
      };
      ai: {
        getSettings: () => Promise<AiSettingsWithKeyFlag>;
        setSettings: (partial: Partial<AiSettings>) => Promise<AiSettings>;
        setClaudeApiKey: (key: string) => Promise<{ success: boolean }>;
        clearClaudeApiKey: () => Promise<{ success: boolean }>;
        testConnection: () => Promise<AiTestConnectionResult>;
        listOllamaModels: () => Promise<string[]>;
        suggestRhymeScheme: (lines: string[]) => Promise<{ scheme: string }>;
        splitLyrics: (text: string) => Promise<ImportedSection[]>;
        reorderForRhymeScheme: (lines: string[], rhymeScheme: string) => Promise<{ lines: string[] }>;
        assist: (
          songId: string,
          partId: string,
          instruction: string,
          rhymeScheme?: string | null
        ) => Promise<{ lines: string[] }>;
        getLog: () => Promise<AiLogEntry[]>;
        clearLog: () => Promise<{ success: boolean }>;
      };
      presets: {
        getAll: () => Promise<SoundPreset[]>;
        create: (input: CreateSoundPresetInput) => Promise<SoundPreset>;
        delete: (id: string) => Promise<{ success: boolean }>;
      };
      music: {
        testConnection: () => Promise<AiTestConnectionResult>;
        serverStatus: () => Promise<AceStepServerStatus>;
        startServer: () => Promise<AceStepServerStatus>;
        stopServer: () => Promise<AceStepServerStatus>;
        browseServerDir: () => Promise<{ path: string; looksValid: boolean } | null>;
        generate: (songId: string, options?: GenerateSongOptions) => Promise<SongTake[]>;
        browseReferenceAudio: () => Promise<string | null>;
        getActive: (songId: string) => Promise<SongGenerationStatus | null>;
        getTakes: (songId: string) => Promise<SongTake[]>;
        getTakeAudio: (takeId: string) => Promise<Uint8Array | null>;
        deleteTake: (takeId: string) => Promise<{ success: boolean }>;
      };
      takes: {
        update: (takeId: string, patch: SongTakePatch) => Promise<SongTake | null>;
        setFavorite: (takeIds: string[], favorite: boolean) => Promise<{ success: boolean }>;
        delete: (takeIds: string[]) => Promise<{ success: boolean }>;
        export: (takeId: string) => Promise<TakeExportResult>;
        exportMany: (takeIds: string[]) => Promise<TakeExportResult>;
      };
    };
  }
}

export {};
