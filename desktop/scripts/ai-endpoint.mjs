// Stands in for an AI endpoint that does not accept calls from a browser (no CORS headers),
// for smoke-windows.ps1.
import { createServer } from "node:http";
createServer((request, response) => {
  response.setHeader("Content-Type", "application/json");
  if (request.headers.authorization !== "Bearer smoke-key") response.statusCode = 401;
  response.end(JSON.stringify({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }] }));
}).listen(9444, "127.0.0.1");
