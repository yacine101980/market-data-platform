import { BadRequestException } from '@nestjs/common';
import { GraphQLScalarType, valueFromASTUntyped } from 'graphql';

export const ProductAttributesScalar = new GraphQLScalarType({
  name: 'ProductAttributes',
  description: 'Dictionnaire JSON des caractéristiques du produit.',
  serialize: (value) => value,
  parseValue: (value) => value,
  parseLiteral: valueFromASTUntyped,
});

function isDocument(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

function validateJson(value: unknown): void {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return;
  }
  if (Array.isArray(value)) {
    value.forEach(validateJson);
    return;
  }
  if (!isDocument(value)) {
    throw new BadRequestException('Valeur d’attribut invalide');
  }
  for (const [name, child] of Object.entries(value)) {
    if (
      !name || name !== name.trim() || /[.$\u0000]/.test(name) ||
      ['__proto__', 'constructor', 'prototype'].includes(name)
    ) {
      throw new BadRequestException('Nom d’attribut invalide');
    }
    validateJson(child);
  }
}

export function validateProductAttributes(value: unknown): Record<string, unknown> {
  if (!isDocument(value)) {
    throw new BadRequestException('Les attributs doivent former un objet JSON');
  }
  validateJson(value);
  return value;
}
