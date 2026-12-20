// The daily build reuses React’s own JSX factories via fixed ESM
// bindings. This avoids repeating the CommonJS property call at every
// element. Keep the runtime, fragments, keys and development build intact.
import * as runtime from 'react/jsx-runtime';

export const {jsx,jsxs,Fragment}=runtime;
