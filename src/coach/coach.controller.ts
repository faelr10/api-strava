import { BadRequestException, Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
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
  chat(@Body('messages') messages: unknown) {
    return this.service.chat(messages);
  }

  /** Visão geral do que as ferramentas do agente calculam: prontidão, carga, ritmos-alvo e limites. */
  @Get('context')
  async context() {
    const data = await this.service.trainingData();
    return { objetivo: data.goalText, ...data.snapshot() };
  }

  @Get('projecao')
  async projection() {
    return (await this.service.trainingData()).goalProjection();
  }

  @Get('objetivo')
  async getGoal() {
    return { objetivo: await this.goals.get() };
  }

  @Put('objetivo')
  async saveGoal(@Body('objetivo') objetivo: unknown) {
    if (typeof objetivo !== 'string' || objetivo.trim().length > MAX_GOAL) {
      throw new BadRequestException(`"objetivo" precisa ser um texto com até ${MAX_GOAL} caracteres`);
    }
    return { objetivo: await this.goals.save(objetivo) };
  }
}
