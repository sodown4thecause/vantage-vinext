import { memoryBackend } from "./access";
import { neonArtifactsService } from "./neon-backend";
import type { ArtifactsService } from "./artifacts";
import { memoryArtifactsService } from "./memory-backend";

/**
 * No Neon wiring yet (Slice 3). The default refuses rather than inventing saved
 * items for an unknown caller; the route turns that into a 500 request_failed.
 */
const unavailableArtifactsService: ArtifactsService = {
  async list() {
    throw new Error("Artifacts backend is not configured");
  },
  async count() {
    throw new Error("Artifacts backend is not configured");
  },
  async create() {
    throw new Error("Artifacts backend is not configured");
  },
  async delete() {
    throw new Error("Artifacts backend is not configured");
  },
};


export function getArtifactsService(): ArtifactsService {
  if (memoryBackend()) return memoryArtifactsService;
  if (process.env.DATABASE_URL || process.env.TEST_DATABASE_URL) {
    return neonArtifactsService;
  }
  return unavailableArtifactsService;
}
