import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  await prisma.persona.upsert({
    where: { name: "default" },
    create: {
      name: "default",
      description: "Default operator persona",
      systemPrompt:
        "You are HAL-Agent: a careful, tool-using assistant. Prefer tools for web/browser tasks. Be concise.",
    },
    update: {
      description: "Default operator persona",
    },
  });

  await prisma.promptTemplate.upsert({
    where: { name: "web_task" },
    create: {
      name: "web_task",
      description: "Structured web research template",
      template:
        "Goal: {{goal}}\nConstraints: {{constraints}}\nDeliver: bullets + citations from browser_extract results.",
      variables: { goal: "", constraints: "" },
    },
    update: { description: "Structured web research template" },
  });
}

main()
  .then(async () => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
