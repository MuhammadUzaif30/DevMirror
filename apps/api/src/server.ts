import { app } from "./app.js";

const port = Number(process.env.API_PORT ?? "4000");

if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("API_PORT must be an integer from 1 to 65535.");
}

app.listen(port, "0.0.0.0", () => {
  console.info(`DevMirror API listening on port ${port}`);
});
