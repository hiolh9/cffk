import { and, eq } from "drizzle-orm";
import { telefuncAction } from "@/server/telefunc-action";

import { pushChannelConfig, siteSetting } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";
import { validateSiteSettingsInput, type SiteSettingsInput } from "@/lib/validators/site";
import { requireAdmin } from "@/server/telefunc-context";
import { getSiteSettings, invalidateSiteSettings } from "./public-settings";

async function internalOnGetSiteSettings() {
  const { database } = requireAdmin();
  return getSiteSettings(database);
}

/**
 * Registration needs outbound email (verification links).
 * Accept ANY enabled EMAIL channel: SMTP, API (Brevo/Resend), etc. — not only SMTP.
 */
async function hasOutboundEmailChannel(db: ReturnType<typeof requireAdmin>["db"]) {
  const [row] = await db
    .select({
      id: pushChannelConfig.id,
      provider: pushChannelConfig.provider,
    })
    .from(pushChannelConfig)
    .where(and(eq(pushChannelConfig.channel, "EMAIL"), eq(pushChannelConfig.isEnabled, true)))
    .limit(1);
  return Boolean(row);
}

async function internalOnSaveSiteSettings(input: SiteSettingsInput) {
  const { database, db } = requireAdmin();
  const values = validateSiteSettingsInput(input);
  if (values.registrationEnabled) {
    const ok = await hasOutboundEmailChannel(db);
    if (!ok) appError("REGISTRATION_SMTP_REQUIRED");
  }
  const now = new Date();
  const [record] = await db
    .insert(siteSetting)
    .values({ id: 1, ...values, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: siteSetting.id, set: { ...values, updatedAt: now } })
    .returning();

  if (!record) appError("SITE_SETTINGS_NOT_FOUND");
  invalidateSiteSettings(database);
  return record;
}

export const onGetSiteSettings = telefuncAction(internalOnGetSiteSettings);
export const onSaveSiteSettings = telefuncAction(internalOnSaveSiteSettings);
