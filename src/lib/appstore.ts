import FirecrawlApp from "@mendable/firecrawl-js";
import { z } from "zod";

const lookupResponseSchema = z.object({
  resultCount: z.number(),
  results: z.array(
    z.object({
      trackId: z.number().optional(),
      trackName: z.string().optional(),
      trackSubtitle: z.string().optional(),
      artistName: z.string().optional(),
      sellerName: z.string().optional(),
      primaryGenreName: z.string().optional(),
      genres: z.array(z.string()).optional(),
      artworkUrl512: z.string().optional(),
      averageUserRating: z.number().optional(),
      userRatingCount: z.number().optional(),
      description: z.string().optional(),
      releaseNotes: z.string().optional(),
      trackViewUrl: z.string().optional(),
      trackContentRating: z.string().optional(),
      screenshotUrls: z.array(z.string()).optional(),
      ipadScreenshotUrls: z.array(z.string()).optional(),
      supportedDevices: z.array(z.string()).optional(),
      version: z.string().optional(),
      currentVersionReleaseDate: z.string().optional(),
    }),
  ),
});

export type AppStoreListing = {
  appId: string;
  name: string;
  subtitle: string | null;
  developer: string;
  icon: string | null;
  category: string | null;
  genres: string[];
  country: string;
  averageRating: number | null;
  ratingCount: number | null;
  description: string | null;
  whatsNew: string | null;
  storeUrl: string | null;
  contentRating: string | null;
  screenshotCount: number;
  ipadScreenshotCount: number;
  version: string | null;
  currentVersionReleaseDate: string | null;
};

export type CompetitorListing = {
  name: string;
  developer: string;
  averageRating: number | null;
  ratingCount: number | null;
  category: string | null;
};

export function extractAppId(url: string): string | null {
  const match = url.match(/id(\d+)/);
  return match?.[1] ?? null;
}

export function extractCountry(url: string): string {
  const match = url.match(/apps\.apple\.com\/([a-z]{2})\//i);
  return match?.[1]?.toLowerCase() ?? "us";
}

export function isAffirmative(input: string): boolean {
  const normalized = input.trim().toLowerCase();
  return /^(yes|yep|yeah|y|confirm|correct|that one|looks right)\b/.test(
    normalized,
  );
}

const firecrawl = new FirecrawlApp({
  apiKey: process.env.FIRECRAWL_API_KEY ?? "",
});

const appStoreExtractSchema = z.object({
  subtitle: z.string().nullable(),
  iphone_screenshot_count: z.number().nullable(),
  ipad_screenshot_count: z.number().nullable(),
});

// Scrape the App Store page with Firecrawl to get fields the iTunes API omits:
// - trackSubtitle is missing for many apps even when visibly set
// - screenshotUrls returns empty arrays for some apps despite screenshots existing
async function scrapeAppStorePage(
  appId: string,
  country: string,
): Promise<{ subtitle: string | null; screenshotCount: number | null; ipadScreenshotCount: number | null }> {
  try {
    const url = `https://apps.apple.com/${country}/app/id${appId}`;
    const result = await firecrawl.scrapeUrl(url, {
      formats: ["extract"],
      extract: {
        schema: appStoreExtractSchema,
        prompt:
          "Extract: (1) the app subtitle — the short tagline shown directly below the app name, not the developer name or category; (2) the number of iPhone screenshots visible in the screenshot gallery; (3) the number of iPad screenshots visible.",
      },
    });
    if (!result.success || !result.extract) return { subtitle: null, screenshotCount: null, ipadScreenshotCount: null };
    const data = appStoreExtractSchema.parse(result.extract);
    return {
      subtitle: data.subtitle ?? null,
      screenshotCount: data.iphone_screenshot_count ?? null,
      ipadScreenshotCount: data.ipad_screenshot_count ?? null,
    };
  } catch {
    return { subtitle: null, screenshotCount: null, ipadScreenshotCount: null };
  }
}

export async function fetchListingById(
  appId: string,
  country: string,
): Promise<AppStoreListing> {
  const endpoint = `https://itunes.apple.com/lookup?id=${appId}&country=${country}`;
  const response = await fetch(endpoint, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`App Store lookup failed with status ${response.status}`);
  }

  const parsed = lookupResponseSchema.parse(await response.json());
  if (!parsed.results[0]) {
    throw new Error("No App Store listing found for that app id");
  }

  const r = parsed.results[0];

  // iTunes API omits trackSubtitle and returns empty screenshotUrls for many apps.
  // Firecrawl renders the JS-heavy App Store page to get the real values.
  const scraped = await scrapeAppStorePage(appId, country);
  const subtitle = r.trackSubtitle ?? scraped.subtitle;
  const screenshotCount = r.screenshotUrls?.length
    ? r.screenshotUrls.length
    : (scraped.screenshotCount ?? 0);
  const ipadScreenshotCount = r.ipadScreenshotUrls?.length
    ? r.ipadScreenshotUrls.length
    : (scraped.ipadScreenshotCount ?? 0);

  return {
    appId,
    name: r.trackName ?? "Unknown App",
    subtitle,
    developer: r.sellerName ?? r.artistName ?? "Unknown Developer",
    icon: r.artworkUrl512 ?? null,
    category: r.primaryGenreName ?? null,
    genres: r.genres ?? [],
    country,
    averageRating: r.averageUserRating ?? null,
    ratingCount: r.userRatingCount ?? null,
    description: r.description ?? null,
    whatsNew: r.releaseNotes ?? null,
    storeUrl: r.trackViewUrl ?? null,
    contentRating: r.trackContentRating ?? null,
    screenshotCount,
    ipadScreenshotCount,
    version: r.version ?? null,
    currentVersionReleaseDate: r.currentVersionReleaseDate ?? null,
  };
}

// Extract the core brand/product name from an app title.
// "YouTube: Watch, Listen, Stream" → "YouTube"
// "Spotify: Music and Podcasts" → "Spotify"
// "ChatGPT" → "ChatGPT"
function coreAppName(name: string): string {
  return name.split(/[:\-–|]/)[0].trim();
}

export async function searchCompetitors(
  appName: string,
  country: string,
  excludeAppId: string,
): Promise<CompetitorListing[]> {
  // Search by the app's own name — this surfaces apps that compete in the same
  // space far more accurately than searching by broad category name.
  const term = coreAppName(appName);
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=software&limit=10&country=${country}&lang=en_us`;
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return [];

    const data = (await response.json()) as {
      results?: Array<{
        trackId?: number;
        trackName?: string;
        artistName?: string;
        sellerName?: string;
        averageUserRating?: number;
        userRatingCount?: number;
        primaryGenreName?: string;
      }>;
    };

    return (data.results ?? [])
      .filter((r) => r.trackId && String(r.trackId) !== excludeAppId)
      .slice(0, 3)
      .map((r) => ({
        name: r.trackName ?? "Unknown",
        developer: r.sellerName ?? r.artistName ?? "Unknown",
        averageRating: r.averageUserRating ?? null,
        ratingCount: r.userRatingCount ?? null,
        category: r.primaryGenreName ?? null,
      }));
  } catch {
    return [];
  }
}
