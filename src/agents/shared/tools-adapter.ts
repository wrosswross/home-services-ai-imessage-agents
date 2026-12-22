// Converts AgentKit Tool objects to the Anthropic SDK Tool format.
// Shared by every agent mode that uses the callClaude tool loop.

import type Anthropic from "@anthropic-ai/sdk";
import type { Tool } from "@inngest/agent-kit";

export type AkTool = Tool.Any & {
  handler: (input: unknown, opts: unknown) => Promise<unknown>;
};

type ZodJsonSchemaExport = {
  toJSONSchema?: () => Record<string, unknown>;
};

type Zod3FieldDef = {
  typeName?: string;
  description?: string;
  innerType?: unknown;
  defaultValue?: unknown;
};

/** Strip keys Anthropic tool schemas do not need. */
function toAnthropicInputSchema(raw: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _s, additionalProperties: _ap, ...rest } = raw;
  return rest;
}

/** Legacy Zod 3 object walker - kept so tests or old shapes still convert. */
function zod3ObjectToJsonSchema(schema: unknown): Record<string, unknown> | null {
  const s = schema as {
    _def?: {
      typeName?: string;
      shape?: () => Record<string, unknown>;
    };
  };

  if (s._def?.typeName !== "ZodObject" || !s._def.shape) return null;

  const shape = s._def.shape();
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const [key, val] of Object.entries(shape)) {
    const rawDef = (val as { _def?: Zod3FieldDef })._def;

    let def: Zod3FieldDef | undefined = rawDef;
    let isOptional = false;
    let isDefault = false;

    if (def?.typeName === "ZodDefault") {
      isDefault = true;
      def = (def.innerType as { _def?: Zod3FieldDef } | undefined)?._def;
    }
    if (def?.typeName === "ZodOptional") {
      isOptional = true;
      def = (def.innerType as { _def?: Zod3FieldDef } | undefined)?._def;
    }

    const typeName = def?.typeName;
    let fieldSchema: Record<string, unknown>;
    if (typeName === "ZodArray") {
      fieldSchema = { type: "array", items: { type: "string" } };
    } else {
      const jsType =
        typeName === "ZodNumber"
          ? "number"
          : typeName === "ZodBoolean"
            ? "boolean"
            : "string";
      fieldSchema = { type: jsType };
    }

    if (rawDef?.description) fieldSchema.description = rawDef.description;
    properties[key] = fieldSchema;

    if (!isOptional && !isDefault) required.push(key);
  }

  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

/**
 * Convert a Zod parameters object to Anthropic's input_schema format.
 * Prefer Zod 4's native toJSONSchema(); fall back to the Zod 3 walker.
 */
export function zodToJsonSchema(schema: unknown): Record<string, unknown> {
  const zodSchema = schema as ZodJsonSchemaExport;
  if (typeof zodSchema.toJSONSchema === "function") {
    return toAnthropicInputSchema(zodSchema.toJSONSchema());
  }

  const legacy = zod3ObjectToJsonSchema(schema);
  if (legacy) return legacy;

  return { type: "object", properties: {} };
}

/**
 * Convert an array of AgentKit tools to the format the Anthropic SDK expects.
 */
export function toolsToAnthropicFormat(tools: AkTool[]): Anthropic.Tool[] {
  return tools.map((t) => {
    const params = (t as { parameters?: { _def?: unknown } }).parameters;
    let inputSchema: Anthropic.Tool["input_schema"];
    try {
      inputSchema = params
        ? (zodToJsonSchema(params) as Anthropic.Tool["input_schema"])
        : { type: "object", properties: {} };
    } catch {
      inputSchema = { type: "object", properties: {} };
    }
    return {
      name: t.name,
      description: (t as { description?: string }).description ?? "",
      input_schema: inputSchema,
    };
  });
}
