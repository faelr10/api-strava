import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { promises as fs } from 'fs';
import * as path from 'path';
import { StravaActivity, StravaSyncState, StravaTokens } from './strava.types';

/**
 * Persistência em arquivos JSON. Para usar um banco de dados, substitua esta
 * classe mantendo os mesmos métodos públicos.
 */
@Injectable()
export class StravaStorage implements OnModuleInit {
  private readonly dir: string;

  constructor(config: ConfigService) {
    this.dir = path.resolve(config.get<string>('STRAVA_DATA_DIR') || './data');
  }

  async onModuleInit() {
    await fs.mkdir(path.join(this.dir, 'details'), { recursive: true });
  }

  getTokens(): Promise<StravaTokens | null> {
    return this.read<StravaTokens | null>('tokens.json', null);
  }

  saveTokens(tokens: StravaTokens): Promise<void> {
    return this.write('tokens.json', tokens);
  }

  getState(): Promise<StravaSyncState> {
    return this.read<StravaSyncState>('state.json', { listComplete: false });
  }

  saveState(state: StravaSyncState): Promise<void> {
    return this.write('state.json', state);
  }

  /** Atividades ordenadas da mais recente para a mais antiga. */
  getActivities(): Promise<StravaActivity[]> {
    return this.read<StravaActivity[]>('activities.json', []);
  }

  async saveActivities(activities: StravaActivity[]): Promise<void> {
    const sorted = [...activities].sort((a, b) => b.start_date.localeCompare(a.start_date));
    await this.write('activities.json', sorted);
  }

  /** Insere ou atualiza pelo id. Retorna quantas atividades eram novas. */
  async upsertActivities(activities: StravaActivity[]): Promise<number> {
    const byId = new Map((await this.getActivities()).map((a) => [a.id, a]));
    let added = 0;
    for (const activity of activities) {
      if (!byId.has(activity.id)) added++;
      byId.set(activity.id, activity);
    }
    await this.saveActivities([...byId.values()]);
    return added;
  }

  getDetail(id: number): Promise<Record<string, unknown> | null> {
    return this.read(path.join('details', `${id}.json`), null);
  }

  saveDetail(id: number, detail: unknown): Promise<void> {
    return this.write(path.join('details', `${id}.json`), detail);
  }

  async listDetailIds(): Promise<Set<number>> {
    const files = await fs.readdir(path.join(this.dir, 'details'));
    return new Set(files.filter((f) => f.endsWith('.json')).map((f) => Number(f.slice(0, -5))));
  }

  private async read<T>(file: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await fs.readFile(path.join(this.dir, file), 'utf8')) as T;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
      throw err;
    }
  }

  private async write(file: string, data: unknown): Promise<void> {
    const target = path.join(this.dir, file);
    const tmp = `${target}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2));
    await fs.rename(tmp, target);
  }
}
