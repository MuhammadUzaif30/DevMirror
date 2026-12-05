import type { HealthResponse } from "@devmirror/shared";
import express from "express";

export const app = express();

app.disable("x-powered-by");

app.get("/api/v1/health", (_request, response) => {
  const payload: HealthResponse = {
    status: "ok",
    service: "api",
  };

  response.status(200).json(payload);
});
