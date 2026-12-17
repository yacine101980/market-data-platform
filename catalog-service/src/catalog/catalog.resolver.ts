
import {
  Resolver,
  Query,
  Mutation,
  Args,
  Context,
} from '@nestjs/graphql';

import { CatalogService } from './catalog.service.js';

import type {
  CreateProductInput,
  UpdateProductInput,
} from './catalog.service.js';

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Request } from 'express';

const load = createRequire(import.meta.url);
const { equalSecret } = load(resolve(process.cwd(), 'security/http.js'));
const { authorizeUser } = load(resolve(process.cwd(), 'security/user-access.js'));

function checkAccess(req: Request, mutation = false) {
  const internal = process.env.MARKET_INTERNAL_TOKEN;
  if (!internal) return;

  if (!equalSecret(req?.headers['x-market-internal'], internal)) {
    throw new ForbiddenException('Acces interne requis.');
  }

  if (mutation || req.headers.authorization) {
    try {
      authorizeUser(req, mutation
        ? ['admin', 'catalog_manager']
        : ['admin', 'cashier', 'analyst', 'logistics', 'catalog_manager', 'service_account']);
    } catch (issue) {
      if ((issue as { status?: number }).status === 401) {
        throw new UnauthorizedException('Connexion requise.');
      }
      throw new ForbiddenException('Acces refuse.');
    }
  }
}

@Resolver('Product')
export class CatalogResolver {
  constructor(
    private readonly catalogService: CatalogService,
  ) {}

  // 1. Lister ou rechercher les produits actifs
  @Query()
  async products(
    @Context('req') req: Request,
    @Args('search') search?: string | null
  ) {
    checkAccess(req);
    return this.catalogService.products(search);
  }

  // 2. Rechercher un produit par identifiant
  @Query()
  async product(
    @Context('req') req: Request,
    @Args('product_id') product_id: number,
  ) {
    checkAccess(req, false);
    return this.catalogService.product(product_id);
  }

  // 3. Créer un produit
  @Mutation()
  async createProduct(
    @Context('req') req: Request,
    @Args('input') input: CreateProductInput,
  ) {
    checkAccess(req, true);
    return this.catalogService.createProduct(input);
  }

  // 4. Modifier un produit
  @Mutation()
  async updateProduct(
    @Context('req') req: Request,
    @Args('input') input: UpdateProductInput,
  ) {
    checkAccess(req, true);
    return this.catalogService.updateProduct(input);
  }

  // 5. Archiver un produit
  @Mutation()
  async archiveProduct(
    @Context('req') req: Request,
    @Args('product_id') product_id: number,
  ) {
    checkAccess(req, true);
    return this.catalogService.archiveProduct(product_id);
  }
}
