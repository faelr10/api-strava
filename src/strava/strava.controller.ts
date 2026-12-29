import {
  BadRequestException,
  Controller,
  DefaultValuePipe,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Redirect,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { AthleteId } from '../auth/athlete-id.decorator';
import { Public } from '../auth/public.decorator';
import { SessionService } from '../auth/session.service';
import { StravaClient } from './strava.client';
import { StravaService } from './strava.service';

const isTrue = (value?: string) => value === 'true' || value === '1';

@Controller('strava')
export class StravaController {
  constructor(
    private readonly client: StravaClient,
    private readonly service: StravaService,
    private readonly sessions: SessionService,
  ) {}

  @Public()
  @Get('connect')
  @Redirect()
  connect() {
    return { url: this.client.createAuthorizeUrl() };
  }

  @Public()
  @Get('callback')
  @Redirect('/')
  async callback(
    @Res({ passthrough: true }) res: Response,
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('scope') scope?: string,
    @Query('error') error?: string,
  ) {
    if (error) throw new BadRequestException(`Autorização negada no Strava: ${error}`);
    if (!this.client.consumeAuthState(state)) {
      throw new BadRequestException('State inválido ou expirado. Abra /strava/connect de novo');
    }
    if (!code) throw new BadRequestException('Parâmetro "code" ausente');
    if (!scope?.split(',').some((s) => s.startsWith('activity:read'))) {
      throw new BadRequestException(
        'Permissão de leitura de atividades não concedida. Abra /strava/connect e marque essa opção',
      );
    }

    const tokens = await this.client.exchangeCode(code);
    const athleteId = tokens.athlete?.id;
    if (!athleteId) {
      throw new BadRequestException('O Strava não devolveu o atleta. Abra /strava/connect de novo');
    }
    this.sessions.attach(res, athleteId);
    return { url: '/' };
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    this.sessions.clear(res);
    return { connected: false };
  }

  @Get('status')
  status(@AthleteId() athleteId: number) {
    return this.service.getStatus(athleteId);
  }

  @Post('sync')
  @HttpCode(200)
  sync(
    @AthleteId() athleteId: number,
    @Query('full') full?: string,
    @Query('details') details?: string,
  ) {
    return this.service.sync(athleteId, { full: isTrue(full), details: isTrue(details) });
  }

  @Get('activities')
  activities(
    @AthleteId() athleteId: number,
    @Query('limit', new DefaultValuePipe(30), ParseIntPipe) limit: number,
    @Query('sport') sport?: string,
  ) {
    if (limit < 1) throw new BadRequestException('"limit" deve ser maior que zero');
    return this.service.listActivities(athleteId, limit, sport);
  }

  @Get('activities/:id')
  async activity(@AthleteId() athleteId: number, @Param('id', ParseIntPipe) id: number) {
    const activity = await this.service.getActivity(athleteId, id);
    if (!activity) throw new NotFoundException(`Atividade ${id} não encontrada`);
    return activity;
  }
}
