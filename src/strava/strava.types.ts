export interface StravaTokens {
  access_token: string;
  refresh_token: string;
  /** Epoch em segundos. */
  expires_at: number;
  athlete?: { id: number; firstname?: string; lastname?: string; [key: string]: unknown };
}

export interface StravaActivity {
  id: number;
  name: string;
  type: string;
  sport_type: string;
  start_date: string;
  start_date_local: string;
  distance: number;
  moving_time: number;
  elapsed_time: number;
  total_elevation_gain: number;
  [key: string]: unknown;
}

export interface StravaSyncState {
  /** Indica que a listagem completa já foi baixada ao menos uma vez sem interrupção. */
  listComplete: boolean;
  lastSyncAt?: string;
}

export interface BestEffort {
  name: string;
  elapsed_time: number;
  /** 1 = recorde pessoal; 2 e 3 = segundo e terceiro melhores tempos. */
  pr_rank?: number | null;
}

export interface StravaStatus {
  connected: boolean;
  lastSyncAt: string | null;
  total: number;
  athlete: { id: number; name: string } | null;
}

export interface SyncOptions {
  full: boolean;
  details: boolean;
}

export interface SyncResult {
  mode: 'full' | 'incremental';
  fetched: number;
  created: number;
  updated: number;
  total: number;
  detailsFetched?: number;
  detailsPending?: number;
  rateLimited: boolean;
}
