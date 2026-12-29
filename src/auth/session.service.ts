import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { Request, Response } from 'express';
import { promises as fs } from 'fs';
import * as path from 'path';

export const SESSION_COOKIE = 'strava_session';
const MAX_AGE_S = 30 * 24 * 60 * 60;

@Injectable()
export class SessionService implements OnModuleInit {
  private readonly logger = new Logger(SessionService.name);
  private secret = '';

  constructor(private readonly config: ConfigService) {}

  async onModuleInit() {
    const fromEnv = this.config.get<string>('SESSION_SECRET')?.trim();
    if (fromEnv) {
      this.secret = fromEnv;
      return;
    }
    const dir = path.resolve(this.config.get<string>('STRAVA_DATA_DIR') || './data');
    const file = path.join(dir, '.session-secret');
    try {
      this.secret = (await fs.readFile(file, 'utf8')).trim();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (!this.secret) {
      this.secret = randomBytes(32).toString('hex');
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(file, `${this.secret}\n`, { mode: 0o600 });
      this.logger.warn('SESSION_SECRET ausente; gravei um segredo em data/.session-secret');
    }
  }

  read(req: Request): number | null {
    const raw = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    return raw ? this.verify(raw) : null;
  }

  attach(res: Response, athleteId: number): void {
    res.cookie(SESSION_COOKIE, this.sign(athleteId), this.cookieOptions());
  }

  clear(res: Response): void {
    res.clearCookie(SESSION_COOKIE, { ...this.cookieOptions(), maxAge: 0 });
  }

  private sign(athleteId: number): string {
    const payload = String(athleteId);
    return `${payload}.${this.hmac(payload)}`;
  }

  private verify(value: string): number | null {
    const dot = value.lastIndexOf('.');
    if (dot <= 0) return null;
    const payload = value.slice(0, dot);
    const sig = value.slice(dot + 1);
    const expected = this.hmac(payload);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const id = Number(payload);
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  private hmac(payload: string): string {
    return createHmac('sha256', this.secret).update(payload).digest('base64url');
  }

  private cookieOptions() {
    const redirect = this.config.get<string>('STRAVA_REDIRECT_URI') || '';
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      path: '/',
      maxAge: MAX_AGE_S * 1000,
      secure: redirect.startsWith('https://'),
    };
  }
}

function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}
