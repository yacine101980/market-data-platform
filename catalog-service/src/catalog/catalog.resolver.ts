
import {
  Resolver,
  Query,
  Mutation,
  Args,
} from '@nestjs/graphql';

import { CatalogService } from './catalog.service.js';

import type {
  CreateProductInput,
  UpdateProductInput,
} from './catalog.service.js';

@Resolver('Product')
export class CatalogResolver {
  constructor(
    private readonly catalogService: CatalogService,
  ) {}

  // 1. Lister ou rechercher les produits actifs
  @Query()
  async products(@Args('search') search?: string | null) {
    return this.catalogService.products(search);
  }

  // 2. Rechercher un produit par identifiant
  @Query()
  async product(
    @Args('product_id') product_id: number,
  ) {
    return this.catalogService.product(product_id);
  }

  // 3. Créer un produit
  @Mutation()
  async createProduct(
    @Args('input') input: CreateProductInput,
  ) {
    return this.catalogService.createProduct(input);
  }

  // 4. Modifier un produit
  @Mutation()
  async updateProduct(
    @Args('input') input: UpdateProductInput,
  ) {
    return this.catalogService.updateProduct(input);
  }

  // 5. Archiver un produit
  @Mutation()
  async archiveProduct(
    @Args('product_id') product_id: number,
  ) {
    return this.catalogService.archiveProduct(product_id);
  }
}
