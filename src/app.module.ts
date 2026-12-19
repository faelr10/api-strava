import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'path';
import { CoachModule } from './coach/coach.module';
import { StravaModule } from './strava/strava.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, '..', 'public'),
      exclude: /^\/(strava|coach)(\/|$)/,
    }),
    StravaModule,
    CoachModule,
  ],
})
export class AppModule {}
