import { createApp } from "./app.js";
import { errorMessage } from "./errors.js";

const { app, config } = await createApp();
try {
  await app.listen({ host: config.HOST, port: config.PORT });
} catch (error) {
  app.log.error({ err: error }, "Failed to start video API");
  await app.close();
  process.exitCode = 1;
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  try { await app.close(); }
  catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  }
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
