import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { promises as fs } from 'fs';
import * as path from 'path';

export const MAX_GOAL = 300;

/** Objetivo do atleta em texto puro, em `<STRAVA_DATA_DIR>/objetivo.txt`. */
@Injectable()
export class GoalStorage {
  private readonly file: string;

  constructor(config: ConfigService) {
    this.file = path.resolve(config.get<string>('STRAVA_DATA_DIR') || './data', 'objetivo.txt');
  }

  async get(): Promise<string | null> {
    try {
      return (await fs.readFile(this.file, 'utf8')).trim() || null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  /** Texto vazio apaga o objetivo. */
  async save(goal: string): Promise<string | null> {
    const text = goal.trim();
    if (!text) {
      await fs.rm(this.file, { force: true });
      return null;
    }
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, `${text}\n`);
    await fs.rename(tmp, this.file);
    return text;
  }
}
