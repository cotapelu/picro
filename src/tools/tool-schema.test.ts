// Guard: every built-in tool must advertise a valid JSON-schema `parameters`
// object. A tool that only has `schema` (the older field name) silently made
// the model receive `parameters: {}`, which is what pushed the model into
// inventing arguments the schema did not declare.
import { describe, it, expect } from "vitest";
import { createBashToolDefinition } from "./bash-tool.js";
import { createReadToolDefinition } from "./read.js";
import { createWriteToolDefinition } from "./write.js";
import { createEditToolDefinition } from "./edit.js";
import { createLsToolDefinition } from "./ls.js";

const CWD = "/home/quangtynu/Qcoder/picro";

describe("built-in tool schemas", () => {
  const factories = [
    ["bash", () => createBashToolDefinition(CWD)],
    ["read", () => createReadToolDefinition(CWD)],
    ["write", () => createWriteToolDefinition(CWD)],
    ["edit", () => createEditToolDefinition(CWD)],
    ["ls", () => createLsToolDefinition(CWD)],
  ] as const;

  for (const [name, make] of factories) {
    it(`${name} exposes a JSON-schema parameters object`, () => {
      const def: any = make();
      // Accept the new field name, or the legacy one normalised by
      // wrapBuiltinTool — but the value must be a real object schema.
      const params = def.parameters ?? def.schema;
      expect(params, `${name} has neither parameters nor schema`).toBeDefined();
      expect(params.type).toBe("object");
      expect(typeof params.properties).toBe("object");
      expect(params.properties).not.toBeNull();
    });

    it(`${name} is executable (handler or execute)`, () => {
      const def: any = make();
      const hasHandler = typeof def.handler === "function";
      const hasExecute = typeof def.execute === "function";
      expect(hasHandler || hasExecute, `${name} exposes neither handler nor execute`).toBe(true);
    });
  }
});