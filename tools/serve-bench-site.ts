import { startBenchSite } from "../apps/bench-site/src/server.js";

const port = Number(process.env.OWH_BENCH_SITE_PORT ?? 4173);
const site = await startBenchSite({ port });

console.log(`bench site: ${site.baseUrl}`);
console.log(`open: ${site.baseUrl}/cases/basic-article.html`);
console.log("Press Ctrl+C to stop.");

await waitUntilInterrupted(async () => {
  await site.close();
});

function waitUntilInterrupted(onStop: () => Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    const stop = async () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      await onStop();
      resolve();
    };

    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
}
