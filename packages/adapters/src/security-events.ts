import { getLogger } from "@livingbot/logging";

export type SecurityEventType = "egress.refused";

export interface SecurityEventInput {
  type: SecurityEventType;
  metadata?: Record<string, string | number | boolean | null | undefined>;
}

/**
 * Record that an outbound-request guard refused a destination. The local product
 * has no security-events table, so the trail goes to the structured log.
 */
export function recordSecurityEvent(event: SecurityEventInput): void {
  getLogger().warn("Security event", {
    "security.event": event.type,
    ...event.metadata,
  });
}
