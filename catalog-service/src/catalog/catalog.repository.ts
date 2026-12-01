
import {
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

@Injectable()
export class CatalogRepository {
  constructor(
    @InjectConnection()
    private readonly connection: Connection,
  ) {}

  // Accéder à la collection MongoDB
  private getCollection() {
    const db = this.connection.db;

    if (!db) {
      throw new ServiceUnavailableException(
        'MongoDB non connecté',
      );
    }

    return db.collection('catalog');
  }

  // 1. Récupérer les produits actifs
  async findAllActive() {
    return this.getCollection()
      .find(
        { status: 'active' },
        { projection: { _id: 0 } },
      )
      .toArray();
  }

  // 2. Rechercher un produit par identifiant
  async findById(product_id: number) {
    return this.getCollection().findOne(
      { product_id },
      { projection: { _id: 0 } },
    );
  }

  // 3. Enregistrer un nouveau produit
  async create(product: {
    product_id: number;
    name: string;
    category: string;
    price_cents: number;
    description: string;
    status: string;
    attributes: Record<string, unknown>;
  }) {
    await this.getCollection().insertOne(product);
    return product;
  }

  // 4. Modifier un produit actif
  async update(
    product_id: number,
    updates: Record<string, string | number>,
  ) {
    return this.getCollection().findOneAndUpdate(
      { product_id, status: 'active' },
      { $set: updates },
      {
        returnDocument: 'after',
        projection: { _id: 0 },
      },
    );
  }

  // 5. Archiver un produit
  async archive(product_id: number) {
    return this.getCollection().findOneAndUpdate(
      { product_id, status: 'active' },
      { $set: { status: 'archived' } },
      {
        returnDocument: 'after',
        projection: { _id: 0 },
      },
    );
  }
}
