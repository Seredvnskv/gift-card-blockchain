import { createInterface } from "node:readline/promises";

export async function readPassword(prompt: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Hasło wpisz w interaktywnym terminalu, bez przekierowania wejścia.");
  }

  const input = createInterface({
    input: process.stdin, output: process.stdout, terminal: true, historySize: 0,
  });
  const controller = new AbortController();
  input.on("SIGINT", () => controller.abort());
  input.on("close", () => controller.abort());
  try {
    return await input.question(prompt, { signal: controller.signal });
  } finally {
    input.close();
  }
}
