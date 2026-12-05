
import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { CatalogRepository } from './catalog.repository.js';
import { validateProductAttributes } from './catalog.attributes.js';

// Création : l'identifiant est facultatif
export interface CreateProductInput {
  product_id?: number | null;
  name: string;
  category: string;
  price_cents: number;
  description?: string | null;
  attributes?: unknown;
}

// Modification : l'identifiant reste obligatoire
export interface UpdateProductInput {
  product_id: number;
  name?: string | null;
  category?: string | null;
  price_cents?: number | null;
  description?: string | null;
  attributes?: unknown;
}

@Injectable()
export class CatalogService {
  constructor(
    private readonly repository: CatalogRepository,
  ) {}

  // 1. Lister ou rechercher les produits actifs
  async products(search?: string | null) {
    const term = search?.trim();
    if (!term) {
      return this.repository.findAllActive();
    }

    // Traiter la ponctuation comme un séparateur, sans les opérateurs de $text.
    const words = term.match(/[\p{L}\p{N}\p{M}]+/gu);
    return words ? this.repository.searchActive(words.join(' ')) : [];
  }

  // 2. Rechercher un produit par identifiant
  async product(product_id: number) {
    this.validateId(product_id);

    return this.repository.findById(product_id);
  }

  // 3. Créer un produit avec génération automatique de l'ID
  async createProduct(input: CreateProductInput) {

    // Si un ID est fourni par un ancien client,
    // nous vérifions qu'il est valide.
    if (input.product_id != null) {
      this.validateId(input.product_id);
    }

    // Validation du nom et de la catégorie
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

    // Validation du prix
    this.validatePrice(input.price_cents);

    // Validation de la description
    if (
      input.description != null &&
      typeof input.description !== 'string'
    ) {
      throw new BadRequestException(
        'Description invalide',
      );
    }

    const attributes = input.attributes === undefined
      ? {}
      : validateProductAttributes(input.attributes);

    try {
      // Génération automatique si aucun ID n'est fourni
      const product_id =
        input.product_id ??
        await this.repository.nextProductId();

      // Construction du produit
      const product = {
        product_id,
        name: input.name.trim(),
        category: input.category.trim(),
        price_cents: input.price_cents,
        description: input.description ?? '',
        status: 'active',
        attributes,
      };

      // Enregistrement dans MongoDB
      return await this.repository.create(product);

    } catch (error) {
      // Erreur MongoDB : identifiant déjà utilisé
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

  // 4. Modifier un produit existant
  async updateProduct(input: UpdateProductInput) {
    this.validateId(input.product_id);

    const updates: Record<string, string | number | Record<string, unknown>> = {};

    // Modification du nom
    if (input.name !== undefined) {
      if (
        typeof input.name !== 'string' ||
        !input.name.trim()
      ) {
        throw new BadRequestException(
          'Nom invalide',
        );
      }

      updates.name = input.name.trim();
    }

    // Modification de la catégorie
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

    // Modification du prix
    if (input.price_cents !== undefined) {
      this.validatePrice(input.price_cents);

      updates.price_cents = input.price_cents as number;
    }

    // Modification de la description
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

    if (input.attributes !== undefined) {
      updates.attributes = validateProductAttributes(input.attributes);
    }

    // Vérifier qu'au moins un champ est modifié
    if (Object.keys(updates).length === 0) {
      throw new BadRequestException(
        'Aucune modification fournie',
      );
    }

    // Enregistrement des modifications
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

  // 5. Archiver un produit sans le supprimer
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

  // 6. Vérifier les identifiants
  private validateId(product_id: number) {
    if (
      !Number.isInteger(product_id) ||
      product_id <= 0 ||
      product_id > 2147483647
    ) {
      throw new BadRequestException(
        'Identifiant produit invalide',
      );
    }
  }

  // 7. Vérifier les prix en centimes
  private validatePrice(
    price: number | null | undefined,
  ) {
    if (
      typeof price !== 'number' ||
      !Number.isInteger(price) ||
      price < 0 ||
      price > 2147483647
    ) {
      throw new BadRequestException(
        'Le prix doit être un entier positif ou nul',
      );
    }
  }
}
