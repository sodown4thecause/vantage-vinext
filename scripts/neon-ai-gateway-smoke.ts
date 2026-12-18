import {
  generateNeonReply,
  listNeonGatewayModels,
  neonGatewayModel,
} from "../lib/ai/neon-gateway.ts";

const models = await listNeonGatewayModels();
const enabled = models.filter((model) => model.enabled !== false);
const byProvider = new Map<string, string[]>();
for (const model of enabled) {
  const provider = model.owned_by ?? "unknown";
  const ids = byProvider.get(provider) ?? [];
  ids.push(model.id);
  byProvider.set(provider, ids);
}

console.log(`Models on this branch: ${enabled.length} enabled of ${models.length}`);
for (const [provider, ids] of [...byProvider].sort(([a], [b]) => a.localeCompare(b))) {
  console.log(`  ${provider}: ${ids.join(", ")}`);
}

const modelId = neonGatewayModel();
if (!enabled.some((model) => model.id === modelId)) {
  throw new Error(`Model ${modelId} is not enabled on this branch.`);
}

const reply = await generateNeonReply(
  "Reply in one short sentence: what is the Neon AI Gateway?",
  modelId,
);
console.log(`\nModel: ${modelId}`);
console.log(`Reply: ${reply.trim()}`);
