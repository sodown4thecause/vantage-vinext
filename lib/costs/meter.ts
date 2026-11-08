/**
 * Cost attribution for meterable provider calls. Slice 3/7 wires this to Neon
 * budget rows; adapters only carry the context so the gate can settle spend
 * against the right workspace/source without an API change later.
 */
export type CostContext = {
  workspaceId?: string;
  sourceKey: string;
};
