import { Injectable } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import { StravaStorage } from '../strava/strava.storage';

export const MAX_GOAL = 300;

/** Objetivo do atleta em texto puro, em `<STRAVA_DATA_DIR>/<athleteId>/objetivo.txt`. */
@Injectable()
export class GoalStorage {
  constructor(private readonly storage: StravaStorage) {}

  async get(athleteId: number): Promise<string | null> {
    try {
      return (await fs.readFile(this.file(athleteId), 'utf8')).trim() || null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  /** Texto vazio apaga o objetivo. */
  async save(athleteId: number, goal: string): Promise<string | null> {
    const file = this.file(athleteId);
    const text = goal.trim();
    if (!text) {
      await fs.rm(file, { force: true });
      return null;
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, `${text}\n`);
    await fs.rename(tmp, file);
    return text;
  }

  private file(athleteId: number): string {
    return path.join(this.storage.userDir(athleteId), 'objetivo.txt');
  }
}
