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
} from '@nestjs/common';
import { StravaClient } from './strava.client';
import { StravaService } from './strava.service';

const isTrue = (value?: string) => value === 'true' || value === '1';

@Controller('strava')
export class StravaController {
  constructor(
    private readonly client: StravaClient,
    private readonly service: StravaService,
  ) {}

  @Get('connect')
  @Redirect()
  connect() {
    return { url: this.client.createAuthorizeUrl() };
  }

  @Get('callback')
  async callback(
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
    const name = [tokens.athlete?.firstname, tokens.athlete?.lastname].filter(Boolean).join(' ');
    return {
      connected: true,
      athlete: name || tokens.athlete?.id,
      next: 'POST /strava/sync',
    };
  }

  @Get('status')
  status() {
    return this.service.getStatus();
  }

  @Post('sync')
  @HttpCode(200)
  sync(@Query('full') full?: string, @Query('details') details?: string) {
    return this.service.sync({ full: isTrue(full), details: isTrue(details) });
  }

  @Get('activities')
  activities(
    @Query('limit', new DefaultValuePipe(30), ParseIntPipe) limit: number,
    @Query('sport') sport?: string,
  ) {
    if (limit < 1) throw new BadRequestException('"limit" deve ser maior que zero');
    return this.service.listActivities(limit, sport);
  }

  @Get('activities/:id')
  async activity(@Param('id', ParseIntPipe) id: number) {
    const activity = await this.service.getActivity(id);
    if (!activity) throw new NotFoundException(`Atividade ${id} não encontrada`);
    return activity;
  }
}
