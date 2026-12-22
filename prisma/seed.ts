import { prisma } from "../lib/prisma";
import { seedShowcase } from "./seedCatalog";

seedShowcase(prisma)
  .then((result) => console.log("Showcase catalog populated:", result))
  .catch((error: unknown) => {
    console.error("Catalog seeding failed.", { code: (error as { code?: string })?.code || "SEED_FAILED" });
    process.exitCode = 1;
  })
  .finally(async () => { await prisma.$disconnect(); });
