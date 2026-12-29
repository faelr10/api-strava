import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/** Id do atleta da sessão. Só use em rotas protegidas pelo SessionGuard. */
export const AthleteId = createParamDecorator((_: unknown, ctx: ExecutionContext): number => {
  return ctx.switchToHttp().getRequest<{ athleteId: number }>().athleteId;
});
