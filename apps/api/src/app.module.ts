import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { DrizzleModule } from './common/db/drizzle.module';
import {
  getJwtAccessSecret,
  JwtAuthGuard,
} from './common/guards/jwt-auth.guard';
import { PermissionsGuard } from './common/guards/permissions.guard';
import { ScopeGuard } from './common/guards/scope.guard';
import { HealthController } from './health.controller';
import { CoreModule } from './modules/core/core.module';
import { CommercialDomainsModule } from './modules/domains/commercial-domains.module';
import { LedgerDomainsModule } from './modules/domains/ledger-domains.module';
import { VerticalsModule } from './modules/verticals/verticals.module';

@Module({
  imports: [
    JwtModule.register({
      global: true,
      secret: getJwtAccessSecret(),
    }),
    DrizzleModule,
    CoreModule,
    LedgerDomainsModule,
    CommercialDomainsModule,
    VerticalsModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionsGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ScopeGuard,
    },
  ],
})
export class AppModule {}
