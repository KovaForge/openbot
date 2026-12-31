// Builds the parts of the opt-in Blood windows around `bun run build`. "wasm" compiles the transcript
// module when the Blood toolchain is here, and "preloads" bundles the two sandboxed preload scripts,
// which must each be one file. A machine without Blood builds the app without the Blood windows.
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";

const log = createOpenBotLogger("blood-build");
const root = resolve(import.meta.dirname, "..");
const generated = join(root, "src/renderer/src/blood-chat/generated");
const wasm = join(generated, "blood_chat.wasm");

if (process.argv[2] === "wasm") {
  // An update service has a short PATH, so the usual install place is checked too.
  const local = join(homedir(), ".local/bin/blood");
  const blood = Bun.which("blood") ?? (existsSync(local) ? local : null);
  if (blood) {
    mkdirSync(generated, { recursive: true });
    const result = Bun.spawnSync(
      [blood, "--frozen", "build", "blood_chat", "-o", wasm, "--emit", "cdylib"].concat([
        "--target",
        "wasm32-unknown-unknown",
        "--opt",
        "s",
      ]),
      {
        cwd: join(root, "tools/blood-chat"),
        env: { ...process.env, BLOOD_TOOLCHAIN: "0.0.28" },
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    if (result.exitCode !== 0) process.exit(result.exitCode ?? 1);
  } else {
    log.info("Blood is not installed. The Blood windows are left out.");
  }
} else if (existsSync(wasm)) {
  for (const name of ["blood-chat", "blood-mission"]) {
    const result = await Bun.build({
      entrypoints: [join(root, `src/preload/${name}.ts`)],
      outdir: join(root, "out/preload"),
      naming: `${name}.cjs`,
      target: "node",
      format: "cjs",
      external: ["electron"],
      minify: true,
    });
    if (!result.success) throw new AggregateError(result.logs, `The ${name} preload did not build.`);
  }
}
