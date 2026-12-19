import { Module } from '@nestjs/common';
import { StravaModule } from '../strava/strava.module';
import { CoachController } from './coach.controller';
import { CoachService } from './coach.service';
import { GoalStorage } from './goal.storage';

@Module({
  imports: [StravaModule],
  controllers: [CoachController],
  providers: [CoachService, GoalStorage],
})
export class CoachModule {}
