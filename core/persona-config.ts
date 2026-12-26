/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { createHash } from "node:crypto";

// The console has always used a lowercase UUID v4 without hyphens. A name alone
// is not enough to identify a managed file, especially in a shared configuration.
export function managedPersonaFile(id: string, memoryRoot = "memory") {
  if (!/^persona_[a-f0-9]{12}4[a-f0-9]{3}[89ab][a-f0-9]{15}$/.test(id) ||
      win32.isAbsolute(memoryRoot) || /^[a-z]:/i.test(memoryRoot)) return;
  const file = join(memoryRoot, "personas", id + ".md");
  if (!file.startsWith(".." + sep)) return file.split(sep).join("/");
}

export function relocatedPersonaFile(root: string, id: string, memoryRoot: string, file: string) {
  const local = managedPersonaFile(id, memoryRoot);
  if (!local || typeof file !== "string" || !win32.isAbsolute(file) || /(?:^|[\\/])\.{1,2}[\\/]/.test(file) ||
      !file.replaceAll("\\", "/").endsWith("/" + local)) return;
  // An explicit path elsewhere within this instance is not a former installation.
  if (isAbsolute(file)) {
    const name = relative(root, file);
    if (!isAbsolute(name) && !name.startsWith(".." + sep) && name !== ".." &&
        name.split(sep).join("/") !== local) return;
  }
  return local;
}

export async function readPersonaPrompt(root: string, config: any, id: string) {
  const file = config.personas[id].file;
  try {
    return await readFile(resolve(root, file), "utf8");
  } catch (error: any) {
    if (error.code === "ENOENT" && file === managedPersonaFile(id, config.memory?.root))
      throw Error("本实例缺少自定义人格文件，请从原实例或备份恢复：" + file);
    throw error;
  }
}

export class PersonaFiles {
  root: string;
  config: any;
  constructor(root: string, config: any, _logger?: any) {
    this.root = root;
    this.config = config;
  }
  async get(id: string) {
    if (typeof id !== "string" || !Object.hasOwn(this.config.personas, id))
      throw Error("人格不存在");
    const prompt = await readPersonaPrompt(this.root, this.config, id);
    return {
      id,
      prompt,
      revision: createHash("sha256").update(prompt).digest("hex"),
    };
  }
}
