import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { StravaClient, StravaRateLimitError } from './strava.client';
import { StravaStorage } from './strava.storage';
import {
  BestEffort,
  StravaActivity,
  StravaStatus,
  SyncOptions,
  SyncResult,
} from './strava.types';

const PAGE_SIZE = 200;
/** Atividades enviadas com atraso (ex.: relógio sincronizado dias depois) podem ter início anterior à última importada. */
const INCREMENTAL_OVERLAP_S = 7 * 24 * 60 * 60;

@Injectable()
export class StravaService {
  private readonly logger = new Logger(StravaService.name);
  private readonly running = new Set<number>();

  constructor(
    private readonly client: StravaClient,
    private readonly storage: StravaStorage,
  ) {}

  async sync(athleteId: number, options: SyncOptions): Promise<SyncResult> {
    if (this.running.has(athleteId)) {
      throw new ConflictException('Já existe uma sincronização em andamento');
    }
    this.running.add(athleteId);
    try {
      return await this.runSync(athleteId, options);
    } finally {
      this.running.delete(athleteId);
    }
  }

  async getStatus(athleteId: number): Promise<StravaStatus> {
    const [tokens, state, activities] = await Promise.all([
      this.storage.getTokens(athleteId),
      this.storage.getState(athleteId),
      this.storage.getActivities(athleteId),
    ]);
    const athlete = tokens?.athlete;
    const name = [athlete?.firstname, athlete?.lastname].filter(Boolean).join(' ');
    return {
      connected: tokens !== null,
      lastSyncAt: state.lastSyncAt ?? null,
      total: activities.length,
      athlete: { id: athleteId, name: name || String(athleteId) },
    };
  }

  /** Inclui `best_efforts` resumidos quando o detalhe da atividade já foi baixado. */
  async listActivities(athleteId: number, limit: number, sport?: string) {
    let activities = await this.storage.getActivities(athleteId);
    if (sport) {
      const wanted = sport.toLowerCase();
      activities = activities.filter(
        (a) => a.sport_type?.toLowerCase() === wanted || a.type?.toLowerCase() === wanted,
      );
    }
    return Promise.all(
      activities.slice(0, limit).map(async (activity) => {
        const detail = await this.storage.getDetail(athleteId, activity.id);
        const efforts = detail?.best_efforts as BestEffort[] | undefined;
        if (!efforts) return activity;
        return {
          ...activity,
          best_efforts: efforts.map(({ name, elapsed_time, pr_rank }) => ({
            name,
            elapsed_time,
            pr_rank: pr_rank ?? null,
          })),
        };
      }),
    );
  }

  async getActivity(athleteId: number, id: number): Promise<Record<string, unknown> | null> {
    const detail = await this.storage.getDetail(athleteId, id);
    if (detail) return detail;
    return (await this.storage.getActivities(athleteId)).find((a) => a.id === id) ?? null;
  }

  private async runSync(athleteId: number, { full, details }: SyncOptions): Promise<SyncResult> {
    const state = await this.storage.getState(athleteId);
    const existing = await this.storage.getActivities(athleteId);

    let after: number | undefined;
    if (!full && state.listComplete && existing.length > 0) {
      after = Math.floor(Date.parse(existing[0].start_date) / 1000) - INCREMENTAL_OVERLAP_S;
    }
    const mode = after === undefined ? 'full' : 'incremental';

    const { activities: fetched, rateLimited: listRateLimited } = await this.fetchList(athleteId, after);

    let created: number;
    if (mode === 'full' && !listRateLimited) {
      const existingIds = new Set(existing.map((a) => a.id));
      created = fetched.filter((a) => !existingIds.has(a.id)).length;
      await this.storage.saveActivities(athleteId, fetched);
    } else {
      created = await this.storage.upsertActivities(athleteId, fetched);
    }

    await this.storage.saveState(athleteId, {
      listComplete: state.listComplete || !listRateLimited,
      lastSyncAt: new Date().toISOString(),
    });

    const all = await this.storage.getActivities(athleteId);
    const result: SyncResult = {
      mode,
      fetched: fetched.length,
      created,
      updated: fetched.length - created,
      total: all.length,
      rateLimited: listRateLimited,
    };

    if (details) {
      const { fetched: detailsFetched, pending, rateLimited } = await this.fetchMissingDetails(
        athleteId,
        all,
        listRateLimited,
      );
      result.detailsFetched = detailsFetched;
      result.detailsPending = pending;
      result.rateLimited ||= rateLimited;
    }

    this.logger.log(`Sync do atleta ${athleteId} concluído: ${JSON.stringify(result)}`);
    return result;
  }

  private async fetchList(athleteId: number, after?: number) {
    const activities: StravaActivity[] = [];
    for (let page = 1; ; page++) {
      let batch: StravaActivity[];
      try {
        batch = await this.client.get<StravaActivity[]>(athleteId, '/athlete/activities', {
          per_page: PAGE_SIZE,
          page,
          after,
        });
      } catch (err) {
        if (err instanceof StravaRateLimitError) {
          this.logger.warn(`Rate limit na listagem (uso: ${err.usage})`);
          return { activities, rateLimited: true };
        }
        throw err;
      }
      activities.push(...batch);
      if (batch.length < PAGE_SIZE) return { activities, rateLimited: false };
    }
  }

  private async fetchMissingDetails(
    athleteId: number,
    activities: StravaActivity[],
    skip: boolean,
  ) {
    const have = await this.storage.listDetailIds(athleteId);
    const missing = activities.filter((a) => !have.has(a.id));
    if (skip) return { fetched: 0, pending: missing.length, rateLimited: true };

    let fetched = 0;
    for (const activity of missing) {
      try {
        const detail = await this.client.get(athleteId, `/activities/${activity.id}`);
        await this.storage.saveDetail(athleteId, activity.id, detail);
        fetched++;
      } catch (err) {
        if (err instanceof StravaRateLimitError) {
          this.logger.warn(`Rate limit nos detalhes (uso: ${err.usage})`);
          return { fetched, pending: missing.length - fetched, rateLimited: true };
        }
        throw err;
      }
    }
    return { fetched, pending: 0, rateLimited: false };
  }
}
