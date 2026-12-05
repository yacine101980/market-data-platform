import { describe, expect, it } from 'vitest';
import { validateProductAttributes } from './catalog.attributes.js';

describe('validateProductAttributes', () => {
  it('préserve les types JSON du catalogue', () => {
    const attributes = { color: 'Noir', size: 39, wireless: true, extra: ['USB', null, { watts: 5 }] };
    expect(validateProductAttributes(attributes)).toEqual(attributes);
    expect(validateProductAttributes({})).toEqual({});
  });

  it('rejette une valeur non documentaire et les clés MongoDB incompatibles', () => {
    expect(() => validateProductAttributes([])).toThrow('objet JSON');
    expect(() => validateProductAttributes(null)).toThrow('objet JSON');
    expect(() => validateProductAttributes({ nested: { '$set': 'valeur' } })).toThrow('Nom d’attribut invalide');
    expect(() => validateProductAttributes({ number: Infinity })).toThrow('Valeur d’attribut invalide');
  });
});
