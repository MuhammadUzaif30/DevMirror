export interface HealthResponse {
  status: "ok";
  service: "api";
}

export interface ReadinessResponse {
  status: "ok" | "unavailable";
  service: "api";
  dependencies: {
    postgres: "ok" | "unavailable";
    redis: "ok" | "unavailable";
  };
}
