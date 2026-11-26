// Resolves the platform's bare `sdk` imports to the local mocks (tests only).
import { registerHooks } from 'node:module';

const MOCK = new URL('./mock/', import.meta.url);

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'sdk' || specifier === 'sdk/api' || specifier === 'sdk/fetch') {
      return { url: new URL('sdk.js', MOCK).href, shortCircuit: true };
    }
    if (specifier === 'sdk/db') return { url: new URL('sdk_db.js', MOCK).href, shortCircuit: true };
    return next(specifier, context);
  },
});
