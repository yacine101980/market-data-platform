import { randomUUID } from 'node:crypto';
import { Test, TestingModule } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';

describe('Catalogue avec MongoDB', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  async function graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
    const response = await request(app.getHttpServer())
      .post('/graphql')
      .send({ query, variables })
      .expect(200);
    expect(response.body.errors).toBeUndefined();
    return response.body.data;
  }

  async function search(search?: string | null) {
    const { products } = await graphql<{ products: { product_id: number }[] }>(
      'query($search: String) { products(search: $search) { product_id } }',
      { search },
    );
    return products.map(({ product_id }) => product_id);
  }

  it('indexe le nom et la description, préserve les attributs et retire les archives', async () => {
    const token = randomUUID().replaceAll('-', '');
    const name = `nomtest${token}`;
    const description = `descriptiontest${token}`;
    const attributes = { color: 'Bleu', size: 42, washable: false, extra: ['sac', { count: 0 }] };
    const { createProduct } = await graphql<{
      createProduct: { product_id: number; attributes: unknown };
    }>(
      `mutation($input: CreateProductInput!) {
        createProduct(input: $input) { product_id attributes }
      }`,
      { input: { name, description, attributes, category: 'Test Catalogue', price_cents: 500 } },
    );
    const id = createProduct.product_id;

    try {
      expect(createProduct.attributes).toEqual(attributes);
      expect(await search(name.toUpperCase())).toEqual([id]);
      expect(await search(`"${description}"`)).toEqual([id]);
      expect(await search(`absent${token}`)).toEqual([]);
      expect(await search(' -- "" ')).toEqual([]);
      expect(await search()).toContain(id);
      expect(await search(null)).toContain(id);
      expect(await search('  ')).toContain(id);

      const { updateProduct } = await graphql<{ updateProduct: { price_cents: number; attributes: unknown } }>(
        'mutation($input: UpdateProductInput!) { updateProduct(input: $input) { price_cents attributes } }',
        { input: { product_id: id, price_cents: 550 } },
      );
      expect(updateProduct).toEqual({ price_cents: 550, attributes });
      const { product } = await graphql<{ product: { product_id: number; attributes: unknown } }>(
        'query($id: Int!) { product(product_id: $id) { product_id attributes } }',
        { id },
      );
      expect(product).toEqual({ product_id: id, attributes });
    } finally {
      const { archiveProduct } = await graphql<{ archiveProduct: { status: string } }>(
        'mutation($id: Int!) { archiveProduct(product_id: $id) { status } }',
        { id },
      );
      expect(archiveProduct.status).toBe('inactive');
    }

    expect(await search(name)).toEqual([]);
    expect(await search(description)).toEqual([]);
    expect(await search()).not.toContain(id);
  });

  afterAll(async () => {
    await app?.close();
  });
});
