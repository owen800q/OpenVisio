// Stands in for a team's OpenVisio server in smoke-windows.ps1. It answers slowly, as one far away does.
import { createServer } from "node:http";
createServer((_, response) => {
  response.setHeader("Content-Type", "text/html");
  const page = "<!doctype html><title>Team</title><body style='background: #e7ecf0'><h1>Team server</h1>";
  setTimeout(() => response.end(page), 1500);
}).listen(9333, "127.0.0.1");
