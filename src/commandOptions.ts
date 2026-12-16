/** Generate yargs subcommands from the same command schemas used by call/MCP. */
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Argv, Options } from "yargs";

import { EditorClientError } from "./types.js";

export interface CatalogCommand {
  name: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  readOnly?: boolean;
  example?: unknown;
}

/** `process_trial_calculate` becomes `process-trial-calculate`. */
export function commandAlias(name: string): string {
  return name.replace(/_/g, "-");
}

export interface PropSpec {
  /** Kebab-case flag name. */
  flag: string;
  /** Original (snake_case) schema property name. */
  prop: string;
  opt: Options;
  /** Parse the flag value as JSON before sending (object/array props). */
  json: boolean;
}

export function firstSentence(desc: string | undefined, max = 120): string {
  if (!desc) return "";
  const m = /^(.{1,120}?[.。](?:\s|$))/.exec(desc);
  const s = (m ? m[1] : desc).trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function schemaToOptions(schema: unknown): PropSpec[] {
  if (!schema || typeof schema !== "object") return [];
  const s = schema as {
    properties?: Record<string, Record<string, unknown> | undefined>;
    required?: string[];
  };
  const required = new Set(s.required ?? []);
  const specs: PropSpec[] = [];
  for (const [prop, p] of Object.entries(s.properties ?? {})) {
    const flag = prop.replace(/_/g, "-");
    const type = typeof p?.type === "string" ? p.type : undefined;
    let json = false;
    const opt: Options = {
      demandOption: required.has(prop),
      describe: firstSentence(typeof p?.description === "string" ? p.description : undefined),
    };
    if (type === "number" || type === "integer") {
      opt.type = "number";
    } else if (type === "boolean") {
      opt.type = "boolean";
    } else if (type === "array" && (p?.items as Record<string, unknown> | undefined)?.type === "string") {
      opt.type = "array";
      opt.string = true;
      if (prop !== "set") opt.coerce = (values: string[]) => values.flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean);
    } else if (type === "object" || type === "array" || (!type && (p?.anyOf || p?.oneOf))) {
      opt.type = "string";
      json = true;
      opt.describe = [opt.describe, "(JSON, or @/absolute/path.json)"].filter(Boolean).join(" ");
    } else {
      opt.type = "string";
      if (Array.isArray(p?.enum)) {
        opt.choices = p.enum as (string | number)[];
      }
    }
    specs.push({ flag, prop, opt, json });
  }
  return specs;
}

function parseJsonFlag(flag: string, value: string): unknown {
  if (value.startsWith("@")) {
    const path = value.slice(1);
    if (!isAbsolute(path)) throw new EditorClientError("validation", `--${flag} @file needs an absolute path, got '${path}'.`, "invalid_arguments");
    try {
      value = readFileSync(path, "utf-8");
    } catch (e) {
      throw new EditorClientError("validation", `--${flag}: cannot read ${path}: ${String(e)}`, "invalid_arguments");
    }
  }
  try {
    return JSON.parse(value);
  } catch (e) {
    throw new EditorClientError("validation", `--${flag} must be valid JSON: ${String(e)}`, "invalid_arguments");
  }
}

/** Register one subcommand per stable domain command. */
export function registerDomainCommands(
  y: Argv,
  commands: CatalogCommand[],
  invoke: (commandName: string, args: Record<string, unknown>) => Promise<void>,
  onError: (err: unknown) => void,
): Argv {
  const taken = new Set<string>();
  for (const t of commands) {
    const alias = taken.has(commandAlias(t.name)) ? t.name : commandAlias(t.name);
    taken.add(alias);
    const specs = schemaToOptions(t.inputSchema);
    const stdinProp = specs.find((sp) => sp.json && (sp.prop === "document" || sp.prop === "patch"))?.prop;
    y = y.command(
      alias,
      firstSentence(t.description),
      (yy) => {
        // A command arg named `version` collides with yargs' built-in flag.
        if (specs.some((sp) => sp.flag === "version")) {
          yy = yy.version(false);
        }
        for (const sp of specs) {
          if (t.name === "background_locate" && sp.prop === "data_version") sp.opt.demandOption = sp.opt.describe;
          yy = yy.option(sp.flag, sp.opt);
        }
        if (stdinProp) {
          yy = yy.option("stdin", { type: "boolean", default: false, describe: `Read --${commandAlias(stdinProp)} JSON from stdin.` });
        }
        return yy;
      },
      async (argv) => {
        try {
          const args: Record<string, unknown> = {};
          if (stdinProp && (argv as Record<string, unknown>).stdin === true) {
            args[stdinProp] = parseJsonFlag("stdin", readFileSync(0, "utf-8"));
          }
          for (const sp of specs) {
            const v = (argv as Record<string, unknown>)[sp.flag];
            if (v === undefined) continue;
            args[sp.prop] = sp.json ? parseJsonFlag(sp.flag, String(v)) : v;
          }
          await invoke(t.name, args);
        } catch (err) {
          onError(err);
        }
      },
    );
  }
  return y;
}
