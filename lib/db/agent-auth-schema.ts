import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

import { user } from "./schema";

/**
 * Agent Auth tables (drizzle/pending/0023_agent_auth.sql). The export names are
 * the model names @better-auth/agent-auth looks up, and the property names are
 * its field names. test/agent-auth-schema.test.ts checks both against the plugin.
 */

const time = (name: string) => timestamp(name, { withTimezone: true });
const userRef = (name: string) => text(name).references(() => user.id, { onDelete: "cascade" });

export const agentHost = pgTable("agent_host", {
  id: text("id").primaryKey(),
  name: text("name"),
  userId: userRef("user_id"),
  /** JSON array, serialised by the plugin. */
  defaultCapabilities: text("default_capabilities"),
  publicKey: text("public_key"),
  kid: text("kid"),
  jwksUrl: text("jwks_url"),
  enrollmentTokenHash: text("enrollment_token_hash"),
  enrollmentTokenExpiresAt: time("enrollment_token_expires_at"),
  status: text("status").notNull().default("active"),
  activatedAt: time("activated_at"),
  expiresAt: time("expires_at"),
  lastUsedAt: time("last_used_at"),
  createdAt: time("created_at").notNull(),
  updatedAt: time("updated_at").notNull(),
}, (t) => [
  index("agent_host_user_id_idx").on(t.userId),
  uniqueIndex("agent_host_kid_uidx").on(t.kid).where(sql`${t.kid} is not null`),
  index("agent_host_enrollment_token_hash_idx").on(t.enrollmentTokenHash),
  index("agent_host_status_idx").on(t.status),
]);

export const agent = pgTable("agent", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  userId: userRef("user_id"),
  hostId: text("host_id").notNull().references(() => agentHost.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("active"),
  mode: text("mode").notNull().default("delegated"),
  publicKey: text("public_key").notNull(),
  kid: text("kid"),
  jwksUrl: text("jwks_url"),
  lastUsedAt: time("last_used_at"),
  activatedAt: time("activated_at"),
  expiresAt: time("expires_at"),
  metadata: text("metadata"),
  createdAt: time("created_at").notNull(),
  updatedAt: time("updated_at").notNull(),
}, (t) => [
  index("agent_user_id_idx").on(t.userId),
  index("agent_host_id_idx").on(t.hostId),
  index("agent_status_idx").on(t.status),
  index("agent_kid_idx").on(t.kid),
]);

export const agentCapabilityGrant = pgTable("agent_capability_grant", {
  id: text("id").primaryKey(),
  agentId: text("agent_id").notNull().references(() => agent.id, { onDelete: "cascade" }),
  capability: text("capability").notNull(),
  deniedBy: userRef("denied_by"),
  grantedBy: userRef("granted_by"),
  expiresAt: time("expires_at"),
  createdAt: time("created_at").notNull(),
  updatedAt: time("updated_at").notNull(),
  status: text("status").notNull().default("active"),
  reason: text("reason"),
  constraints: text("constraints"),
}, (t) => [
  index("agent_capability_grant_agent_id_idx").on(t.agentId),
  index("agent_capability_grant_capability_idx").on(t.capability),
  index("agent_capability_grant_granted_by_idx").on(t.grantedBy),
  index("agent_capability_grant_status_idx").on(t.status),
]);

export const approvalRequest = pgTable("approval_request", {
  id: text("id").primaryKey(),
  method: text("method").notNull(),
  agentId: text("agent_id").references(() => agent.id, { onDelete: "cascade" }),
  hostId: text("host_id").references(() => agentHost.id, { onDelete: "cascade" }),
  userId: userRef("user_id"),
  capabilities: text("capabilities"),
  status: text("status").notNull().default("pending"),
  userCodeHash: text("user_code_hash"),
  loginHint: text("login_hint"),
  bindingMessage: text("binding_message"),
  clientNotificationToken: text("client_notification_token"),
  clientNotificationEndpoint: text("client_notification_endpoint"),
  deliveryMode: text("delivery_mode"),
  interval: integer("interval").notNull(),
  lastPolledAt: time("last_polled_at"),
  expiresAt: time("expires_at").notNull(),
  createdAt: time("created_at").notNull(),
  updatedAt: time("updated_at").notNull(),
}, (t) => [
  index("approval_request_agent_id_idx").on(t.agentId),
  index("approval_request_host_id_idx").on(t.hostId),
  index("approval_request_user_id_idx").on(t.userId),
  index("approval_request_status_idx").on(t.status),
  index("approval_request_user_code_hash_idx").on(t.userCodeHash),
]);

/** Ours, not the plugin's: used token ids, so every Worker instance sees a replay. */
export const agentAuthReplay = pgTable("agent_auth_replay", {
  id: text("id").primaryKey(),
  expiresAt: time("expires_at").notNull(),
}, (t) => [index("agent_auth_replay_expires_at_idx").on(t.expiresAt)]);
