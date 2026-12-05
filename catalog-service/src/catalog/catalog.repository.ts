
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

  async searchActive(search: string) {
    return this.getCollection()
      .find(
        { status: 'active', $text: { $search: search } },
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



  // Générer un identifiant produit unique dans MongoDB
  async nextProductId(): Promise<number> {
    const db = this.connection.db;

    if (!db) {
      throw new ServiceUnavailableException(
        'MongoDB non connecté',
      );
    }

    const catalog = this.getCollection();

    // Empêcher deux produits d'avoir le même ID,
    // y compris les produits archivés.
    await catalog.createIndex(
  { product_id: 1 },
  {
    unique: true,
    name: 'ux_product_id',
  },
);

    // Rechercher le plus grand identifiant existant.
    // Ne pas filtrer sur status : les ID archivés restent réservés.
    const latest = await catalog
      .find(
        { product_id: { $type: 'number' } },
        { projection: { product_id: 1, _id: 0 } },
      )
      .sort({ product_id: -1 })
      .limit(1)
      .next();

    const maxExisting =
      typeof latest?.product_id === 'number'
        ? latest.product_id
        : 0;

    // Collection réservée aux compteurs techniques.
    const counters = db.collection<{
      _id: string;
      seq: number;
    }>('counters');

    // Initialisation sans jamais diminuer le compteur.
    await counters.updateOne(
      { _id: 'catalog_product_id' },
      { $max: { seq: maxExisting } },
      { upsert: true },
    );

    // Incrémentation atomique.
    const counter = await counters.findOneAndUpdate(
      { _id: 'catalog_product_id' },
      { $inc: { seq: 1 } },
      { returnDocument: 'after' },
    );

    if (
      !counter ||
      !Number.isInteger(counter.seq) ||
      counter.seq <= 0 ||
      counter.seq > 2147483647
    ) {
      throw new Error(
        'Impossible de générer un identifiant produit valide',
      );
    }

    return counter.seq;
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
    await this.getCollection().createIndex(
  { product_id: 1 },
  {
    unique: true,
    name: 'ux_product_id',
  },
);

    await this.getCollection().insertOne(product);
    return product;
  }

  // 4. Modifier un produit actif
  async update(
    product_id: number,
    updates: Record<string, string | number | Record<string, unknown>>,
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
      { $set: { status: 'inactive' } },
      {
        returnDocument: 'after',
        projection: { _id: 0 },
      },
    );
  }
}
