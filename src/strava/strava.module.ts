import { Module } from '@nestjs/common';
import { StravaClient } from './strava.client';
import { StravaController } from './strava.controller';
import { StravaService } from './strava.service';
import { StravaStorage } from './strava.storage';

@Module({
  controllers: [StravaController],
  providers: [StravaStorage, StravaClient, StravaService],
  exports: [StravaService, StravaStorage],
})
export class StravaModule {}
