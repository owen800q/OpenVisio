// Stands in for a team's OpenVisio server in smoke-windows.ps1.
import { createServer } from "node:http";
createServer((_, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end("<!doctype html><title>Team</title><h1>Team server</h1>");
}).listen(9333, "127.0.0.1");
