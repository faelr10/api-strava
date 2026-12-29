import { BadRequestException, Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { AthleteId } from '../auth/athlete-id.decorator';
import { CoachService } from './coach.service';
import { GoalStorage, MAX_GOAL } from './goal.storage';

@Controller('coach')
export class CoachController {
  constructor(
    private readonly service: CoachService,
    private readonly goals: GoalStorage,
  ) {}

  @Post('chat')
  @HttpCode(200)
  chat(@AthleteId() athleteId: number, @Body('messages') messages: unknown) {
    return this.service.chat(athleteId, messages);
  }

  /** Visão geral do que as ferramentas do agente calculam: prontidão, carga, ritmos-alvo e limites. */
  @Get('context')
  async context(@AthleteId() athleteId: number) {
    const data = await this.service.trainingData(athleteId);
    return { objetivo: data.goalText, ...data.snapshot() };
  }

  @Get('projecao')
  async projection(@AthleteId() athleteId: number) {
    return (await this.service.trainingData(athleteId)).goalProjection();
  }

  @Get('objetivo')
  async getGoal(@AthleteId() athleteId: number) {
    return { objetivo: await this.goals.get(athleteId) };
  }

  @Put('objetivo')
  async saveGoal(@AthleteId() athleteId: number, @Body('objetivo') objetivo: unknown) {
    if (typeof objetivo !== 'string' || objetivo.trim().length > MAX_GOAL) {
      throw new BadRequestException(`"objetivo" precisa ser um texto com até ${MAX_GOAL} caracteres`);
    }
    return { objetivo: await this.goals.save(athleteId, objetivo) };
  }
}
