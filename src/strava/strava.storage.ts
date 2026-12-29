import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { promises as fs } from 'fs';
import * as path from 'path';
import { StravaActivity, StravaSyncState, StravaTokens } from './strava.types';

const LEGACY_FILES = ['tokens.json', 'activities.json', 'state.json', 'objetivo.txt'];

/**
 * Persistência em arquivos JSON, uma pasta por atleta: `<STRAVA_DATA_DIR>/<athleteId>/`.
 * Para usar um banco de dados, substitua esta classe mantendo os mesmos métodos públicos.
 */
@Injectable()
export class StravaStorage implements OnModuleInit {
  private readonly logger = new Logger(StravaStorage.name);
  readonly dir: string;

  constructor(config: ConfigService) {
    this.dir = path.resolve(config.get<string>('STRAVA_DATA_DIR') || './data');
  }

  async onModuleInit() {
    await fs.mkdir(this.dir, { recursive: true });
    await this.migrateLegacy();
  }

  userDir(athleteId: number): string {
    if (!Number.isInteger(athleteId) || athleteId <= 0) {
      throw new Error(`athleteId inválido: ${athleteId}`);
    }
    return path.join(this.dir, String(athleteId));
  }

  getTokens(athleteId: number): Promise<StravaTokens | null> {
    return this.read(athleteId, 'tokens.json', null);
  }

  saveTokens(athleteId: number, tokens: StravaTokens): Promise<void> {
    return this.write(athleteId, 'tokens.json', tokens);
  }

  getState(athleteId: number): Promise<StravaSyncState> {
    return this.read(athleteId, 'state.json', { listComplete: false });
  }

  saveState(athleteId: number, state: StravaSyncState): Promise<void> {
    return this.write(athleteId, 'state.json', state);
  }

  /** Atividades ordenadas da mais recente para a mais antiga. */
  getActivities(athleteId: number): Promise<StravaActivity[]> {
    return this.read(athleteId, 'activities.json', []);
  }

  async saveActivities(athleteId: number, activities: StravaActivity[]): Promise<void> {
    const sorted = [...activities].sort((a, b) => b.start_date.localeCompare(a.start_date));
    await this.write(athleteId, 'activities.json', sorted);
  }

  /** Insere ou atualiza pelo id. Retorna quantas atividades eram novas. */
  async upsertActivities(athleteId: number, activities: StravaActivity[]): Promise<number> {
    const byId = new Map((await this.getActivities(athleteId)).map((a) => [a.id, a]));
    let added = 0;
    for (const activity of activities) {
      if (!byId.has(activity.id)) added++;
      byId.set(activity.id, activity);
    }
    await this.saveActivities(athleteId, [...byId.values()]);
    return added;
  }

  getDetail(athleteId: number, id: number): Promise<Record<string, unknown> | null> {
    return this.read(athleteId, path.join('details', `${id}.json`), null);
  }

  saveDetail(athleteId: number, id: number, detail: unknown): Promise<void> {
    return this.write(athleteId, path.join('details', `${id}.json`), detail);
  }

  async listDetailIds(athleteId: number): Promise<Set<number>> {
    try {
      const files = await fs.readdir(path.join(this.userDir(athleteId), 'details'));
      return new Set(files.filter((f) => f.endsWith('.json')).map((f) => Number(f.slice(0, -5))));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Set();
      throw err;
    }
  }

  /** Move o layout antigo (`data/tokens.json`, etc.) para `data/<athleteId>/`. */
  private async migrateLegacy() {
    const tokensPath = path.join(this.dir, 'tokens.json');
    let tokens: StravaTokens;
    try {
      tokens = JSON.parse(await fs.readFile(tokensPath, 'utf8')) as StravaTokens;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }

    const athleteId = tokens.athlete?.id;
    if (!Number.isInteger(athleteId) || !athleteId || athleteId <= 0) {
      this.logger.warn('tokens.json antigo sem id de atleta; migração ignorada');
      return;
    }

    const dest = this.userDir(athleteId);
    await fs.mkdir(path.join(dest, 'details'), { recursive: true });

    for (const name of LEGACY_FILES) {
      await this.moveIfFree(path.join(this.dir, name), path.join(dest, name));
    }
    await this.moveDetails(path.join(this.dir, 'details'), path.join(dest, 'details'));
    this.logger.log(`Dados antigos migrados para ${dest}`);
  }

  private async moveIfFree(from: string, to: string) {
    try {
      await fs.access(from);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    try {
      await fs.access(to);
      this.logger.warn(`Já existe ${to}; mantive o arquivo antigo em ${from}`);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    await fs.rename(from, to);
  }

  private async moveDetails(from: string, to: string) {
    let files: string[];
    try {
      files = await fs.readdir(from);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    await fs.mkdir(to, { recursive: true });
    for (const file of files) {
      await this.moveIfFree(path.join(from, file), path.join(to, file));
    }
    const leftover = await fs.readdir(from);
    if (leftover.length === 0) await fs.rmdir(from);
  }

  private async read<T>(athleteId: number, file: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await fs.readFile(path.join(this.userDir(athleteId), file), 'utf8')) as T;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
      throw err;
    }
  }

  private async write(athleteId: number, file: string, data: unknown): Promise<void> {
    const target = path.join(this.userDir(athleteId), file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2));
    await fs.rename(tmp, target);
  }
}
