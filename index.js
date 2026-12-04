/**
 * dsh-perf-freeze — host half.
 *
 * Deliberately does nothing at runtime. It exists only because the browser half
 * is discovered by scanning *mounted Loader entries* for a package whose
 * package.json declares `dsh.client`; without a mounted host row the client
 * half is never served to the shell. So: one no-op row in cordis.patch.yml, and
 * the real work happens in client.js.
 */

/** Stable cordis plugin name (must match package.json `name`). */
export const name = 'dsh-perf-freeze'

/** Nothing to inject: this half touches no service. */
export const inject = []

/** No host-side work. */
export function apply() {}
