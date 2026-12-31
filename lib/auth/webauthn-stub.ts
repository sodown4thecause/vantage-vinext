/**
 * Stands in for @simplewebauthn/server in the built Worker (vite.config.ts).
 *
 * @better-auth/agent-auth imports that package for `proofOfPresence`, which we
 * leave off. Its X.509 dependency crashes when the bundled module loads, and
 * that took every /api/auth route down, with Agent Auth on or off. If
 * `proofOfPresence` is ever turned on, remove the alias first.
 */
const unavailable = async (): Promise<never> => {
  throw new Error("WebAuthn is not available in this build");
};

export const generateAuthenticationOptions = unavailable;
export const verifyAuthenticationResponse = unavailable;
