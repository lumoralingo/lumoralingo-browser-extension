import { startMockBackend } from "../apps/mock-backend/src/server.js";

const port = Number(process.env.OWH_MOCK_BACKEND_PORT ?? 5123);
const backend = await startMockBackend({ port });

console.log(`mock backend: ${backend.apiBaseUrl}`);
console.log("Press Ctrl+C to stop.");

await waitUntilInterrupted(async () => {
  await backend.close();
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
