import { spawn } from "node:child_process";

const port = Number(process.env.SMOKE_PORT ?? 8789);
const model = process.env.JEV_MODEL;
const stripBodyModel =
  process.env.JEV_STRIP_BODY_MODEL !== undefined
    ? process.env.JEV_STRIP_BODY_MODEL === "true"
    : undefined;
const includeImage = process.env.JEV_INCLUDE_IMAGE !== "false";

const child = spawn("npx", ["cf", "dev", "--", "--port", String(port)], {
  stdio: ["ignore", "pipe", "pipe"],
  env: process.env,
});

let logs = "";
child.stdout.on("data", (chunk) => {
  logs += chunk.toString();
});
child.stderr.on("data", (chunk) => {
  logs += chunk.toString();
});

async function waitForHealth(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`cf dev exited early (${child.exitCode}):\n${logs}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return;
    } catch {
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for cf dev on port ${port}:\n${logs}`);
}

try {
  await waitForHealth();
  const res = await fetch(`http://127.0.0.1:${port}/smoke/jev`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stripBodyModel, includeImage }),
  });
  const text = await res.text();
  try {
    console.log(JSON.stringify(JSON.parse(text), null, 2));
  } catch {
    console.log(text);
  }
  if (!res.ok) {
    process.exitCode = 1;
  }
} finally {
  child.kill("SIGTERM");
}
