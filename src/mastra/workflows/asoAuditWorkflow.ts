import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { fetchListingById } from "@/src/lib/appstore";
import { asoAuditAgent } from "@/src/mastra/agents/asoAuditAgent";

const auditInputSchema = z.object({
  appId: z.string(),
  country: z.string().default("us"),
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

const auditOutputSchema = z.object({
  listing: listingSchema,
  markdown: z.string(),
});

const fetchListingStep = createStep({
  id: "fetch-listing",
  inputSchema: auditInputSchema,
  outputSchema: listingSchema,
  execute: async ({ inputData }) => {
    return fetchListingById(inputData.appId, inputData.country);
  },
});

const runAuditStep = createStep({
  id: "run-audit",
  inputSchema: listingSchema,
  outputSchema: auditOutputSchema,
  execute: async ({ inputData }) => {
    const prompt = `
App listing data:
${JSON.stringify(inputData, null, 2)}

Run the ASO audit and produce the required format.
`;

    const response = await asoAuditAgent.generate(prompt);
    const markdown =
      typeof response === "string"
        ? response
        : "text" in response && typeof response.text === "string"
          ? response.text
          : "Unable to generate audit output.";

    return {
      listing: inputData,
      markdown,
    };
  },
});

export const asoAuditWorkflow = createWorkflow({
  id: "aso-audit-workflow",
  inputSchema: auditInputSchema,
  outputSchema: auditOutputSchema,
  steps: [fetchListingStep, runAuditStep],
});

asoAuditWorkflow.then(fetchListingStep).then(runAuditStep).commit();
