import { pino } from "pino";
import { countLogError } from "./metrics";

const isTest = process.env.NODE_ENV === "test";

export const logger = pino({
  level: process.env.LOG_LEVEL || "info",
  enabled: !isTest,
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "password",
      "passwordHash",
      "token",
      "*.password",
      "*.passwordHash",
      "*.token",
    ],
    censor: "[REDACTED]",
  },
  hooks: {
    // Erros por minuto para a monitorização (nível error = 50, fatal = 60).
    logMethod(args, method, level) {
      if (level >= 50) countLogError();
      return method.apply(this, args);
    },
  },
});
