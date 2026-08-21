import { z, type ZodTypeAny } from "zod";

export type ToolDefinition = {
  name: string;
  description: string;
  parameters: z.ZodType<unknown>;
};

export const webSearchArgs = z.object({
  query: z.string().min(1),
});

export const memoryAppendArgs = z.object({
  note: z.string().min(1),
});

export const browserGotoArgs = z.object({
  browserSessionId: z.string().min(1),
  url: z.string().url(),
});

export const browserClickArgs = z.object({
  browserSessionId: z.string().min(1),
  selector: z.string().min(1),
});

export const browserFillArgs = z.object({
  browserSessionId: z.string().min(1),
  selector: z.string().min(1),
  value: z.string(),
});

export const browserScreenshotArgs = z.object({
  browserSessionId: z.string().min(1),
  fullPage: z.boolean().optional(),
});

export const browserExtractArgs = z.object({
  browserSessionId: z.string().min(1),
  selector: z.string().optional(),
});

export const browserCloseArgs = z.object({
  browserSessionId: z.string().min(1),
});

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "web_search",
    description: "Search the public web for a query (uses a simple provider stub unless configured).",
    parameters: webSearchArgs,
  },
  {
    name: "memory_append",
    description: "Append a durable note to session scratchpad (persisted server-side).",
    parameters: memoryAppendArgs,
  },
  {
    name: "browser_goto",
    description: "Open a URL in a controlled browser session.",
    parameters: browserGotoArgs,
  },
  {
    name: "browser_click",
    description: "Click an element via CSS selector.",
    parameters: browserClickArgs,
  },
  {
    name: "browser_fill",
    description: "Fill an input via CSS selector.",
    parameters: browserFillArgs,
  },
  {
    name: "browser_screenshot",
    description: "Capture a PNG screenshot of the current page.",
    parameters: browserScreenshotArgs,
  },
  {
    name: "browser_extract",
    description: "Extract visible text from the page or a selector.",
    parameters: browserExtractArgs,
  },
  {
    name: "browser_close",
    description: "Close a browser session and release resources.",
    parameters: browserCloseArgs,
  },
];

export function getToolDefinition(name: string): ToolDefinition | undefined {
  return TOOL_DEFINITIONS.find((t) => t.name === name);
}

export function toOpenAITools() {
  return TOOL_DEFINITIONS.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: zodToJsonSchema(t.parameters),
    },
  }));
}

export function toAnthropicTools() {
  return TOOL_DEFINITIONS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: zodToJsonSchema(t.parameters) as {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
    },
  }));
}

/** Minimal JSON-schema-like object for OpenAI tools (subset). */
function zodToJsonSchema(schema: z.ZodType<unknown>): Record<string, unknown> {
  if (schema instanceof z.ZodObject) {
    const shape = schema.shape as Record<string, ZodTypeAny>;
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [key, value] of Object.entries(shape)) {
      properties[key] = zodTypeToProp(value);
      if (!(value instanceof z.ZodOptional)) required.push(key);
    }
    return { type: "object", properties, required };
  }
  return { type: "object", properties: {}, required: [] as string[] };
}

function zodTypeToProp(zt: ZodTypeAny): Record<string, unknown> {
  const unwrapped = unwrapZod(zt);
  if (unwrapped instanceof z.ZodString) return { type: "string" };
  if (unwrapped instanceof z.ZodNumber) return { type: "number" };
  if (unwrapped instanceof z.ZodBoolean) return { type: "boolean" };
  if (unwrapped instanceof z.ZodArray) {
    return { type: "array", items: zodTypeToProp(unwrapped.element) };
  }
  return { type: "string" };
}

function unwrapZod(zt: ZodTypeAny): ZodTypeAny {
  if (zt instanceof z.ZodOptional || zt instanceof z.ZodNullable) return unwrapZod(zt.unwrap());
  if (zt instanceof z.ZodDefault) return unwrapZod(zt.removeDefault());
  return zt;
}
