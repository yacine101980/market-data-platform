
import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { CatalogRepository } from './catalog.repository.js';

export interface CreateProductInput {
  product_id: number;
  name: string;
  category: string;
  price_cents: number;
  description?: string | null;
}

export interface UpdateProductInput {
  product_id: number;
  name?: string | null;
  category?: string | null;
  price_cents?: number | null;
  description?: string | null;
}

@Injectable()
export class CatalogService {
  constructor(
    private readonly repository: CatalogRepository,
  ) {}

  // 1. Afficher les produits actifs
  async products() {
    return this.repository.findAllActive();
  }

  // 2. Rechercher un produit par identifiant
  async product(product_id: number) {
    this.validateId(product_id);
    return this.repository.findById(product_id);
  }

  // 3. Créer un produit
  async createProduct(input: CreateProductInput) {
    this.validateId(input.product_id);

    if (
      typeof input.name !== 'string' ||
      !input.name.trim() ||
      typeof input.category !== 'string' ||
      !input.category.trim()
    ) {
      throw new BadRequestException(
        'Nom ou catégorie invalide',
      );
    }

    this.validatePrice(input.price_cents);

    if (
      input.description != null &&
      typeof input.description !== 'string'
    ) {
      throw new BadRequestException(
        'Description invalide',
      );
    }

    const product = {
      product_id: input.product_id,
      name: input.name.trim(),
      category: input.category.trim(),
      price_cents: input.price_cents,
      description: input.description ?? '',
      status: 'active',
      attributes: {},
    };

    try {
      return await this.repository.create(product);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 11000
      ) {
        throw new ConflictException(
          'Ce produit existe déjà',
        );
      }

      throw error;
    }
  }

  // 4. Modifier un produit
  async updateProduct(input: UpdateProductInput) {
    this.validateId(input.product_id);

    const updates: Record<string, string | number> = {};

    if (input.name !== undefined) {
      if (
        typeof input.name !== 'string' ||
        !input.name.trim()
      ) {
        throw new BadRequestException('Nom invalide');
      }
      updates.name = input.name.trim();
    }

    if (input.category !== undefined) {
      if (
        typeof input.category !== 'string' ||
        !input.category.trim()
      ) {
        throw new BadRequestException(
          'Catégorie invalide',
        );
      }
      updates.category = input.category.trim();
    }

   
if (input.price_cents !== undefined) {
  const price = input.price_cents;

  if (
    price === null ||
    !Number.isInteger(price) ||
    price < 0
  ) {
    throw new BadRequestException(
      'Le prix doit être un entier positif ou nul',
    );
  }

  updates.price_cents = price;
}


    if (input.description !== undefined) {
      if (
        input.description !== null &&
        typeof input.description !== 'string'
      ) {
        throw new BadRequestException(
          'Description invalide',
        );
      }
      updates.description = input.description ?? '';
    }

    if (Object.keys(updates).length === 0) {
      throw new BadRequestException(
        'Aucune modification fournie',
      );
    }

    const product = await this.repository.update(
      input.product_id,
      updates,
    );

    if (!product) {
      throw new NotFoundException(
        'Produit actif introuvable',
      );
    }

    return product;
  }

  // 5. Archiver un produit
  async archiveProduct(product_id: number) {
    this.validateId(product_id);

    const product = await this.repository.archive(
      product_id,
    );

    if (!product) {
      throw new NotFoundException(
        'Produit actif introuvable ou déjà archivé',
      );
    }

    return product;
  }

  // Validation des identifiants
  private validateId(product_id: number) {
    if (
      !Number.isInteger(product_id) ||
      product_id <= 0
    ) {
      throw new BadRequestException(
        'Identifiant produit invalide',
      );
    }
  }

  // Validation des prix
  private validatePrice(price: number | null) {
    if (
      typeof price !== 'number' ||
      !Number.isInteger(price) ||
      price < 0
    ) {
      throw new BadRequestException(
        'Prix invalide',
      );
    }
  }
}
