'use strict';

// Dans les images Docker, chaque service a la forme /app/src et /app/shared :
// le code importe donc '../shared/...'. Dans le dépôt, ce dossier est services/shared.
// Ce crochet de résolution reproduit la disposition des images pour les tests.
const Module = require('node:module');
const path = require('node:path');

const services = path.resolve(__dirname, '..', '..');
const shared = path.join(services, 'shared');
const original = Module._resolveFilename;

Module._resolveFilename = function resolve(request, parent, ...rest) {
  if (request.startsWith('../shared/') && parent?.filename) {
    const relative = path.relative(services, parent.filename).split(path.sep);
    if (relative.length === 3 && relative[1] === 'src') {
      return original.call(this, path.join(shared, request.slice('../shared/'.length)), parent, ...rest);
    }
  }
  return original.call(this, request, parent, ...rest);
};
