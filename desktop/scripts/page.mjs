// Runs JavaScript in the page of a running OpenVisio for Windows and prints the result.
// WebView2 must have been started with --remote-debugging-port=9222; see smoke-windows.ps1.
// Usage: node page.mjs "<expression>"
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let page;
for (let i = 0; i < 60 && !page; i++) {
  const pages = await fetch("http://127.0.0.1:9222/json").then((r) => r.json()).catch(() => []);
  page = pages.find((p) => p.type === "page" && p.url.startsWith("http"));
  if (!page) await wait(1000);
}
if (!page) throw new Error("The app shows no page.");
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = () => reject(new Error("No connection to the page."));
});
const answer = await new Promise((resolve) => {
  socket.onmessage = (event) => resolve(JSON.parse(event.data));
  socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: process.argv[2], awaitPromise: true, returnByValue: true, userGesture: true } }));
});
socket.close();
if (answer.error || answer.result.exceptionDetails) throw new Error(JSON.stringify(answer.error ?? answer.result.exceptionDetails));
console.log(JSON.stringify(answer.result.result.value));
