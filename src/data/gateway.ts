import { demoJobs, demoModels, demoSources } from "./demo";
import { z } from "zod";
import { jobSchema, modelSchema, sourceSchema, type Job, type Model, type Source } from "@/domain/schema";

export interface Snapshot {
  origin: "demo" | "live";
  models: Model[];
  sources: Source[];
  jobs: Job[];
}

export interface ResearchGateway {
  getSnapshot(): Promise<Snapshot>;
}

export const demoSnapshot: Snapshot = { origin: "demo", models: demoModels, sources: demoSources, jobs: demoJobs };

export const demoGateway: ResearchGateway = {
  async getSnapshot() { return demoSnapshot; },
};

export const liveSnapshot = z.object({ origin: z.literal("live"), models: z.array(modelSchema),
  sources: z.array(sourceSchema), jobs: z.array(jobSchema) }).refine(payload =>
  [...payload.models, ...payload.sources, ...payload.jobs].every(item => item.origin === "live"));

export const emptyLiveSnapshot: Snapshot = { origin: "live", models: [], sources: [], jobs: [] };
