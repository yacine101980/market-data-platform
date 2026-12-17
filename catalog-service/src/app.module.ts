
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver } from '@nestjs/apollo';
import type { ApolloDriverConfig } from '@nestjs/apollo';

import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

import { CatalogResolver } from './catalog/catalog.resolver.js';
import { CatalogService } from './catalog/catalog.service.js';
import { CatalogRepository } from './catalog/catalog.repository.js';
import { ProductAttributesScalar } from './catalog/catalog.attributes.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),

    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri:
          'mongodb://catalog_svc:' +
          encodeURIComponent(
            config.getOrThrow<string>('CATALOG_DB_PASSWORD'),
          ) +
          '@mongo:27017/market_catalog?authSource=market_catalog',
      }),
    }),

    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      typePaths: ['./src/**/*.graphql'],
      resolvers: { ProductAttributes: ProductAttributesScalar },
      context: ({ req }: { req: import('express').Request }) => ({ req }),
      graphiql: true,
      introspection: true,
    }),
  ],

  controllers: [AppController],

  providers: [
    AppService,
    CatalogResolver,
    CatalogService,
    CatalogRepository,
  ],
})
export class AppModule {}
