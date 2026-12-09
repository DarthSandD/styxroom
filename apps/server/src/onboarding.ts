import type { OnboardingState } from "@styxroom/protocol";
import type { StyxDatabase } from "./database.js";

/** Value stored in the meta table (setting:onboarding): done once the owner dismisses the guide */
const SETTING_KEY = "onboarding";

/**
 * Whether the first-use guide should appear: remembered by Styx, not by the browser.
 * The web UI only looks at whether this browser ever stored a nickname, so a new device, a
 * new browser, or one cleared site-data wipe treats the owner as a new user and guides them
 * again; here the whole Styx decides, in this order:
 * 1. The owner clicked "Start using" or "Skip" on any device (PUT /api/onboarding): recorded
 *    once, never shown again on any device
 * 2. Never recorded, but this Styx is already in use — any room has an agent, or a Feishu /
 *    WeChat connection is configured (not deleted; paused counts too) — also counts as done,
 *    so existing users upgrading do not get guided again
 * 3. Neither: genuinely first use; the web UI decides by browser (its first screen checks
 *    synchronously whether this browser recorded anything, without waiting for this endpoint)
 */
export class Onboarding {
  constructor(
    private readonly deps: {
      database: StyxDatabase;
      /** Whether any Feishu / WeChat connection exists that was not deleted (paused or with an expired auth counts too; connections do not belong to a room) */
      hasImConnections: () => boolean;
    },
  ) {}

  state(): OnboardingState {
    if (this.deps.database.getSetting(SETTING_KEY) === "done") return "done";
    return this.deps.database.hasAgents() || this.deps.hasImConnections() ? "done" : "pending";
  }

  /** The owner clicked "Start using" or "Skip": record it; clicking again is harmless */
  finish(): OnboardingState {
    this.deps.database.setSetting(SETTING_KEY, "done");
    return "done";
  }
}
