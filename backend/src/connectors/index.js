// Connector registry, ported from ForKind in types.go.
import { m3uConnector } from './m3u.js';
import { xtreamConnector } from './xtream.js';
import { stalkerConnector } from './stalker.js';

export function forKind(kind) {
  switch (kind) {
    case 'm3u':
      return m3uConnector;
    case 'xtream':
      return xtreamConnector;
    case 'stalker':
      return stalkerConnector;
    default:
      throw new Error(`unknown provider kind "${kind}"`);
  }
}

export { m3uConnector, xtreamConnector, stalkerConnector };
