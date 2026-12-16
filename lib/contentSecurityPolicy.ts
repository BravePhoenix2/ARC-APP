/** Nonces authorize Next/React boot scripts; wallet WASM remains usable. */
export function contentSecurityPolicy(nonce: string, development = false) {
  if (!/^[A-Za-z0-9+/]{22}==$/.test(nonce)) throw new Error("Invalid script nonce.");
  return `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${development ? " 'unsafe-eval'" : ""}; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'`;
}
