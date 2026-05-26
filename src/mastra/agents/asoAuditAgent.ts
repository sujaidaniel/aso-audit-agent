import { Agent } from "@mastra/core/agent";
import { asoAuditSkill } from "@/src/mastra/skills/asoAuditSkill";

export const asoAuditAgent = new Agent({
  name: "aso-audit-agent",
  instructions: `${asoAuditSkill}

Use only the provided listing data. When inferring, state it clearly.
Return markdown with clear headings, compact tables, and specific recommendations.`,
  model: {
    providerId: "openai",
    modelId: process.env.NIM_MODEL_ID ?? "stepfun-ai/step-3.5-flash",
    url: process.env.NIM_BASE_URL ?? "https://integrate.api.nvidia.com/v1",
    apiKey: process.env.NVIDIA_NIM_API_KEY,
  },
});
