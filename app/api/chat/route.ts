import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  extractAppId,
  extractCountry,
  fetchListingById,
  isAffirmative,
  searchCompetitors,
} from "@/src/lib/appstore";
import { asoAuditAgent } from "@/src/mastra/agents/asoAuditAgent";
import { asoAuditWorkflow } from "@/src/mastra/workflows/asoAuditWorkflow";

const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
});

const listingSchema = z.object({
  appId: z.string(),
  name: z.string(),
  subtitle: z.string().nullable(),
  developer: z.string(),
  icon: z.string().nullable(),
  category: z.string().nullable(),
  genres: z.array(z.string()),
  country: z.string(),
  averageRating: z.number().nullable(),
  ratingCount: z.number().nullable(),
  description: z.string().nullable(),
  whatsNew: z.string().nullable(),
  storeUrl: z.string().nullable(),
  contentRating: z.string().nullable(),
  screenshotCount: z.number(),
  ipadScreenshotCount: z.number(),
  version: z.string().nullable(),
  currentVersionReleaseDate: z.string().nullable(),
});

const chatStateSchema = z.object({
  stage: z.enum(["idle", "awaiting-confirmation", "running-audit"]).default("idle"),
  pendingListing: listingSchema.nullable().default(null),
});

const requestSchema = z.object({
  messages: z.array(messageSchema),
  state: chatStateSchema.optional(),
  stream: z.boolean().optional(),
});

function findAppStoreUrl(text: string): string | null {
  const match = text.match(/https?:\/\/apps\.apple\.com\/[^\s)]+/i);
  return match?.[0] ?? null;
}

function formatUnknownError(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.toString();
  }
  if (typeof error === "string") {
    return error;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return "Unknown error";
  }
}

function formatConfirmationMessage(listing: z.infer<typeof listingSchema>): string {
  const lines: string[] = [];

  if (listing.icon) {
    lines.push(`![${listing.name} icon](${listing.icon})\n`);
  }

  lines.push(`**${listing.name}**`);
  if (listing.subtitle) lines.push(`*${listing.subtitle}*`);
  lines.push("");
  lines.push(`- **Developer:** ${listing.developer}`);
  lines.push(`- **Category:** ${listing.category ?? "Unknown"}`);
  lines.push(`- **Country:** ${listing.country.toUpperCase()}`);
  if (listing.averageRating !== null) {
    lines.push(
      `- **Rating:** ${listing.averageRating.toFixed(1)} ★ (${(listing.ratingCount ?? 0).toLocaleString()} ratings)`,
    );
  }
  lines.push("");
  lines.push("Is this the app you meant?");

  return lines.join("\n");
}

const MAX_AUDIT_STREAM_MS = 240_000;

const idleState = { stage: "idle" as const, pendingListing: null };

export async function POST(req: NextRequest) {
  try {
    const body = requestSchema.parse(await req.json());
    const state = body.state ?? { stage: "idle" as const, pendingListing: null };
    const lastUser = [...body.messages].reverse().find((m) => m.role === "user");

    if (!lastUser) {
      return NextResponse.json(
        {
          message: "Paste an App Store URL to start an ASO audit.",
          state,
        },
        { status: 200 },
      );
    }

    if (state.stage === "awaiting-confirmation" && state.pendingListing) {
      if (!isAffirmative(lastUser.content)) {
        return NextResponse.json(
          {
            message:
              "No problem. Paste the correct Apple App Store URL and I will check it first.",
            state: idleState,
          },
          { status: 200 },
        );
      }

      const listing = state.pendingListing;

      if (body.stream) {
        const encoder = new TextEncoder();

        const stream = new ReadableStream({
          async start(controller) {
            const enqueue = (obj: Record<string, unknown>) =>
              controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));

            let emittedText = false;

            try {
              enqueue({ type: "status", message: "Fetching competitor data..." });

              const competitors = await searchCompetitors(
                listing.name,
                listing.country,
                listing.appId,
              );

              enqueue({ type: "status", message: "Running ASO audit..." });

              const prompt = buildAuditPrompt(listing, competitors);
              const streamResult = await asoAuditAgent.stream(prompt);
              const textReader = streamResult.textStream.getReader();
              const startedAt = Date.now();

              while (true) {
                if (Date.now() - startedAt > MAX_AUDIT_STREAM_MS) {
                  enqueue({
                    type: "error",
                    message: "Audit timed out before completion. Showing partial output.",
                  });
                  enqueue({ type: "done", state: idleState });
                  await textReader.cancel();
                  return;
                }

                const { done, value } = await Promise.race([
                  textReader.read(),
                  new Promise<ReadableStreamReadResult<string>>((resolve) =>
                    setTimeout(() => resolve({ done: false, value: "" }), 1000),
                  ),
                ]);

                if (done) break;
                const chunk = value ?? "";
                if (!chunk) continue;
                emittedText = true;
                enqueue({ type: "delta", chunk });
              }

              if (!emittedText) {
                const fallbackPrompt = `
Provide a concise ASO quick audit using only this listing data:
${JSON.stringify(listing, null, 2)}

Return: overall score out of 100, top 3 quick wins, top 3 high-impact changes. Under 300 words.
`;
                const quick = await asoAuditAgent.generate(fallbackPrompt);
                const quickText =
                  typeof quick === "string"
                    ? quick
                    : "text" in quick && typeof quick.text === "string"
                      ? quick.text
                      : "Unable to generate audit.";

                enqueue({ type: "delta", chunk: `\n\n${quickText}` });
              }

              enqueue({ type: "done", state: idleState, listing });
            } catch (error) {
              enqueue({
                type: "error",
                message: `Something went wrong: ${formatUnknownError(error)}`,
              });
              enqueue({ type: "done", state: idleState });
            } finally {
              controller.close();
            }
          },
        });

        return new Response(stream, {
          headers: {
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
          },
        });
      }

      // Non-streaming: use workflow (re-fetches + generates)
      const run = await asoAuditWorkflow.createRunAsync();
      const result = await run.start({
        inputData: {
          appId: listing.appId,
          country: listing.country,
        },
      });

      if (result.status !== "success") {
        const detail =
          result.status === "failed"
            ? formatUnknownError(result.error)
            : `status=${result.status}`;
        throw new Error(`Workflow did not complete successfully (${detail}).`);
      }

      return NextResponse.json(
        {
          message: result.result.markdown,
          state: idleState,
          listing: result.result.listing,
        },
        { status: 200 },
      );
    }

    const url = findAppStoreUrl(lastUser.content);
    if (!url) {
      return NextResponse.json(
        {
          message:
            "I need an Apple App Store URL. Example:\nhttps://apps.apple.com/us/app/spotify-music-and-podcasts/id324684580",
          state,
        },
        { status: 200 },
      );
    }

    const appId = extractAppId(url);
    if (!appId) {
      return NextResponse.json(
        {
          message: "Could not extract an app id from that URL. Try the full listing link.",
          state,
        },
        { status: 200 },
      );
    }

    const listing = await fetchListingById(appId, extractCountry(url));
    return NextResponse.json(
      {
        message: formatConfirmationMessage(listing),
        state: { stage: "awaiting-confirmation", pendingListing: listing },
        listing,
      },
      { status: 200 },
    );
  } catch (error) {
    return NextResponse.json(
      {
        message: `Something went wrong: ${formatUnknownError(error)}`,
      },
      { status: 500 },
    );
  }
}

function buildAuditPrompt(
  listing: z.infer<typeof listingSchema>,
  competitors: Array<{
    name: string;
    developer: string;
    averageRating: number | null;
    ratingCount: number | null;
    category: string | null;
  }>,
): string {
  const na = "Not available";
  const listingBlock = [
    `App name (title):       ${listing.name}`,
    `Subtitle:               ${listing.subtitle ?? "NOT SET"}`,
    `Developer:              ${listing.developer}`,
    `Category:               ${listing.category ?? na}`,
    `Genres:                 ${listing.genres.join(", ") || na}`,
    `Country storefront:     ${listing.country.toUpperCase()}`,
    `Average rating:         ${listing.averageRating != null ? `${listing.averageRating.toFixed(2)} ★` : na}`,
    `Rating count:           ${listing.ratingCount != null ? listing.ratingCount.toLocaleString() : na}`,
    `iPhone screenshots:     ${listing.screenshotCount > 0 ? `${listing.screenshotCount} (max 10)` : "unavailable from API — do not score as 0; use category norm"}`,
    `iPad screenshots:       ${listing.ipadScreenshotCount > 0 ? `${listing.ipadScreenshotCount} (max 10)` : "unavailable from API — do not score as 0; use category norm"}`,
    `Content rating:         ${listing.contentRating ?? na}`,
    `Version:                ${listing.version ?? na}`,
    `Last updated:           ${listing.currentVersionReleaseDate ?? na}`,
    `Store URL:              ${listing.storeUrl ?? na}`,
    ``,
    `Description:`,
    listing.description ?? na,
    ``,
    `What's New:`,
    listing.whatsNew ?? na,
  ].join("\n");

  // Include the audited app as row 0 so the model can compare ratings
  // directly from the table rather than relying on its own (often wrong) knowledge.
  const auditedRow = `0. [AUDITED APP] ${listing.name} — ${listing.averageRating != null ? `${listing.averageRating.toFixed(2)}★` : "no rating"} (${listing.ratingCount != null ? listing.ratingCount.toLocaleString() : "?"} ratings) — ${listing.category ?? na}`;

  const competitorBlock =
    competitors.length > 0
      ? [
          auditedRow,
          ...competitors.map(
            (c, i) =>
              `${i + 1}. ${c.name} by ${c.developer} — ${c.averageRating != null ? `${c.averageRating.toFixed(2)}★` : "no rating"} (${c.ratingCount != null ? c.ratingCount.toLocaleString() : "?"} ratings) — ${c.category ?? na}`,
          ),
        ].join("\n")
      : `${auditedRow}\nNo competitor data available.`;

  const subtitleLine = listing.subtitle
    ? `SUBTITLE       : "${listing.subtitle}" [${listing.subtitle.length}/30 chars] ← IS SET. Score 3–9.`
    : `SUBTITLE       : NOT SET ← score 0`;

  const screenshotsAvailable = listing.screenshotCount > 0;
  const screenshotLine = screenshotsAvailable
    ? `SCREENSHOTS    : ${listing.screenshotCount} iPhone / ${listing.ipadScreenshotCount} iPad (max 10 each)`
    : `SCREENSHOTS    : unavailable from API ← score 0, rationale "data unavailable from iTunes API"`;
  const denominator = screenshotsAvailable ? 100 : 85;

  return `
KEY FIELDS — READ BEFORE SCORING
==================================
TITLE          : "${listing.name}" [${listing.name.length}/30 chars]
${subtitleLine}
RATING         : ${listing.averageRating != null ? `${listing.averageRating.toFixed(2)}★ across ${listing.ratingCount?.toLocaleString()} ratings` : "no rating data"}
${screenshotLine}
OVERALL SCORE DENOMINATOR: ${denominator} (use this exact number in "Overall ASO Score: X / ${denominator}")

FULL LISTING DATA
=================
${listingBlock}

RATING COMPARISON (use ONLY these numbers — do not infer ratings from your own knowledge)
==========================================================================================
${competitorBlock}

Run the full ASO audit.
`;
}
