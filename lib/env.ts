/**
 * Environment access for adapters: a plain string record, satisfied by both
 * `process.env` (Node / nodejs_compat) and Worker bindings-like objects in
 * tests. Adapters never require Node-only APIs for configuration.
 */
export type AdapterEnv = Record<string, string | undefined>;
