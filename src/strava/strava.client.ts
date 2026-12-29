import {
  BadGatewayException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { StravaStorage } from './strava.storage';
import { StravaTokens } from './strava.types';

const API_BASE = 'https://www.strava.com/api/v3';
const OAUTH_BASE = 'https://www.strava.com/oauth';
const SCOPE = 'read,activity:read_all';
const AUTH_STATE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;

export class StravaRateLimitError extends Error {
  constructor(readonly usage: string | null) {
    super('Limite de requisições do Strava atingido');
  }
}

@Injectable()
export class StravaClient {
  private readonly pendingAuthStates = new Map<string, number>();
  /** Um refresh por atleta: o Strava invalida o refresh token antigo. */
  private readonly refreshing = new Map<number, Promise<StravaTokens>>();

  constructor(
    private readonly config: ConfigService,
    private readonly storage: StravaStorage,
  ) {}

  createAuthorizeUrl(): string {
    const state = randomBytes(16).toString('hex');
    const now = Date.now();
    for (const [key, createdAt] of this.pendingAuthStates) {
      if (now - createdAt > AUTH_STATE_TTL_MS) this.pendingAuthStates.delete(key);
    }
    this.pendingAuthStates.set(state, now);

    const params = new URLSearchParams({
      client_id: this.config.getOrThrow<string>('STRAVA_CLIENT_ID'),
      redirect_uri: this.redirectUri,
      response_type: 'code',
      approval_prompt: 'auto',
      scope: SCOPE,
      state,
    });
    return `${OAUTH_BASE}/authorize?${params}`;
  }

  consumeAuthState(state: string | undefined): boolean {
    if (!state) return false;
    const createdAt = this.pendingAuthStates.get(state);
    this.pendingAuthStates.delete(state);
    return createdAt !== undefined && Date.now() - createdAt <= AUTH_STATE_TTL_MS;
  }

  async exchangeCode(code: string): Promise<StravaTokens> {
    const tokens = await this.tokenRequest({ grant_type: 'authorization_code', code });
    const athleteId = tokens.athlete?.id;
    if (!athleteId) {
      throw new UnauthorizedException('O Strava não devolveu o atleta. Abra /strava/connect de novo');
    }
    await this.storage.saveTokens(athleteId, tokens);
    return tokens;
  }

  async get<T>(
    athleteId: number,
    path: string,
    query: Record<string, string | number | undefined> = {},
  ): Promise<T> {
    const url = new URL(API_BASE + path);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    let res = await this.fetchWithToken(url, await this.getAccessToken(athleteId));
    if (res.status === 401) {
      res = await this.fetchWithToken(url, (await this.refresh(athleteId)).access_token);
    }

    if (res.status === 429) throw new StravaRateLimitError(res.headers.get('x-ratelimit-usage'));
    if (res.status === 401) {
      throw new UnauthorizedException('Token do Strava inválido. Reconecte em /strava/connect');
    }
    if (!res.ok) {
      throw new BadGatewayException(`Strava respondeu ${res.status}: ${await res.text()}`);
    }
    return (await res.json()) as T;
  }

  private get redirectUri(): string {
    return (
      this.config.get<string>('STRAVA_REDIRECT_URI') ||
      `http://localhost:${this.config.get('PORT') || 3000}/strava/callback`
    );
  }

  private fetchWithToken(url: URL, accessToken: string): Promise<Response> {
    return this.fetchStrava(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  }

  private async fetchStrava(url: URL | string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      const cause = (err as Error & { cause?: Error }).cause?.message ?? (err as Error).message;
      throw new BadGatewayException(
        `Não foi possível conectar ao Strava (${cause}). Verifique a internet e tente de novo`,
      );
    }
  }

  private async getAccessToken(athleteId: number): Promise<string> {
    const tokens = await this.storage.getTokens(athleteId);
    if (!tokens) {
      throw new UnauthorizedException('Strava não conectado. Abra /strava/connect primeiro');
    }
    const expiresSoon = tokens.expires_at - 60 <= Date.now() / 1000;
    return expiresSoon ? (await this.refresh(athleteId)).access_token : tokens.access_token;
  }

  /** Requisições concorrentes do mesmo atleta compartilham o refresh. */
  private refresh(athleteId: number): Promise<StravaTokens> {
    let pending = this.refreshing.get(athleteId);
    if (!pending) {
      pending = this.doRefresh(athleteId).finally(() => this.refreshing.delete(athleteId));
      this.refreshing.set(athleteId, pending);
    }
    return pending;
  }

  private async doRefresh(athleteId: number): Promise<StravaTokens> {
    const current = await this.storage.getTokens(athleteId);
    if (!current) {
      throw new UnauthorizedException('Strava não conectado. Abra /strava/connect primeiro');
    }
    const fresh = await this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: current.refresh_token,
    });
    const tokens = { ...fresh, athlete: fresh.athlete ?? current.athlete };
    await this.storage.saveTokens(athleteId, tokens);
    return tokens;
  }

  private async tokenRequest(params: Record<string, string>): Promise<StravaTokens> {
    const res = await this.fetchStrava(`${OAUTH_BASE}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.config.getOrThrow<string>('STRAVA_CLIENT_ID'),
        client_secret: this.config.getOrThrow<string>('STRAVA_CLIENT_SECRET'),
        ...params,
      }),
    });
    if (res.status === 400 || res.status === 401) {
      throw new UnauthorizedException(
        `Strava recusou o token (${await res.text()}). Reconecte em /strava/connect`,
      );
    }
    if (!res.ok) {
      throw new BadGatewayException(`Strava respondeu ${res.status}: ${await res.text()}`);
    }
    const body = (await res.json()) as StravaTokens;
    return {
      access_token: body.access_token,
      refresh_token: body.refresh_token,
      expires_at: body.expires_at,
      athlete: body.athlete,
    };
  }
}
