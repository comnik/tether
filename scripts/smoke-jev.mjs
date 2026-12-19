import { unstable_dev } from "wrangler";

const model = process.env.JEV_MODEL;
const stripBodyModel = process.env.JEV_STRIP_BODY_MODEL === "true";
const includeImage = process.env.JEV_INCLUDE_IMAGE !== "false";

const worker = await unstable_dev("src/index.ts", {
  config: "wrangler.toml",
  local: true,
  experimental: { disableExperimentalWarning: true },
});

try {
  const res = await worker.fetch("/smoke/jev", {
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
  await worker.stop();
}
