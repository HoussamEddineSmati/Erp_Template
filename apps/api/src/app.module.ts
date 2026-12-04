import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { DrizzleModule } from './common/db/drizzle.module';
import { getJwtAccessSecret } from './common/config/env';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { PermissionsGuard } from './common/guards/permissions.guard';
import { ScopeGuard } from './common/guards/scope.guard';
import { appThrottlerOptions } from './common/throttle/throttle.config';
import { HealthController } from './health.controller';
import { CoreModule } from './modules/core/core.module';
import { CommercialDomainsModule } from './modules/domains/commercial-domains.module';
import { LedgerDomainsModule } from './modules/domains/ledger-domains.module';
import { VerticalsModule } from './modules/verticals/verticals.module';

@Module({
  imports: [
    JwtModule.registerAsync({
      global: true,
      // Resolved lazily at DI time (after env is loaded/validated); throws in production if unset.
      useFactory: () => ({ secret: getJwtAccessSecret() }),
    }),
    ThrottlerModule.forRoot(appThrottlerOptions),
    DrizzleModule,
    CoreModule,
    LedgerDomainsModule,
    CommercialDomainsModule,
    VerticalsModule,
  ],
  controllers: [HealthController],
  providers: [
    // Rate limiting runs first so unauthenticated floods are rejected before any DB work.
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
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
