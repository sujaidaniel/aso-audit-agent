import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { extractAppId, extractCountry, fetchListingById } from "@/src/lib/appstore";

export const extractAppStoreUrlTool = createTool({
  id: "extract-app-store-url",
  description: "Extract app id and storefront country from an App Store URL.",
  inputSchema: z.object({
    url: z.string().url(),
  }),
  outputSchema: z.object({
    appId: z.string(),
    country: z.string(),
  }),
  execute: async ({ context }) => {
    const appId = extractAppId(context.url);
    if (!appId) {
      throw new Error("Could not extract an app id from the App Store URL.");
    }

    return {
      appId,
      country: extractCountry(context.url),
    };
  },
});

export const fetchAppListingTool = createTool({
  id: "fetch-app-listing",
  description:
    "Fetch surface-level metadata from the App Store listing for an app id and country.",
  inputSchema: z.object({
    appId: z.string(),
    country: z.string().default("us"),
  }),
  outputSchema: z.object({
    appId: z.string(),
    name: z.string(),
    developer: z.string(),
    icon: z.string().nullable(),
    category: z.string().nullable(),
    country: z.string(),
    averageRating: z.number().nullable(),
    ratingCount: z.number().nullable(),
    description: z.string().nullable(),
    whatsNew: z.string().nullable(),
    storeUrl: z.string().nullable(),
    contentRating: z.string().nullable(),
    screenshotCount: z.number(),
  }),
  execute: async ({ context }) => {
    return fetchListingById(context.appId, context.country);
  },
});
