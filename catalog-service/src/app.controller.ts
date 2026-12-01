
import {
  Controller,
  Get,
  ServiceUnavailableException,
} from '@nestjs/common';

import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { AppService } from './app.service.js';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    @InjectConnection()
    private readonly connection: Connection,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  @Get('health/mongodb')
  async checkMongoDB() {
    const db = this.connection.db;

    if (!db) {
      throw new ServiceUnavailableException(
        'MongoDB non connecté',
      );
    }

    const products = await db
      .collection('catalog')
      .countDocuments({});

    return {
      status: 'ok',
      database: db.databaseName,
      products,
    };
  }
}
