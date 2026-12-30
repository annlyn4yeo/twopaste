import { newKey, isKey, tidy, derive, encrypt, decrypt } from "./crypto.js";
import { qr } from "./qr.js";

const $ = (id) => document.getElementById(id);
let session; // { key, token }
let clip = null; // decrypted Blob on screen
let etag = null;
let queue = Promise.resolve();

// Pastes, clears and refreshes run one at a time, in order, so a slow one can't overwrite a newer one.
const inTurn = (job) => (queue = queue.then(job));

const OFFLINE = "Can't reach the server.";
const TOUCH = matchMedia("(pointer: coarse)").matches; // no Ctrl+V, no right-click
const say = (text) => ($("status").textContent = text);

async function api(method, body) {
  const headers = { Authorization: `Bearer ${session.token}` };
  if (method === "GET" && etag) headers["If-None-Match"] = etag;
  // The time limit stops one dead connection from blocking the queue for good.
  const signal = AbortSignal.timeout(120_000);
  const res = await fetch("/api/clip", { method, body, headers, signal, cache: "no-store" }).catch(() => {
    throw new Error(OFFLINE);
  });
  if (res.status === 413) throw new Error("Too large. The limit is 10 MB.");
  if (res.status === 429) throw new Error("Too many requests. Wait a minute and try again.");
  if (!res.ok && res.status !== 304) throw new Error(`Server error (${res.status}).`);
  return res;
}

async function show(blob) {
  const text = blob?.type === "text/plain" ? await blob.text() : "";
  URL.revokeObjectURL($("image").src);
  clip = blob;
  $("text").textContent = text;
  $("text").hidden = !text;
  $("image").hidden = !blob || !!text;
  if (blob && !text) $("image").src = URL.createObjectURL(blob);
  else $("image").removeAttribute("src");
  $("empty").hidden = !!blob;
  const lostFocus = !blob && [$("copy"), $("clear")].includes(document.activeElement);
  $("copy").hidden = $("clear").hidden = !blob;
  $("hold").hidden = true;
  $("actions").classList.toggle("filled", !!blob); // Copy takes over from Paste as the main button
  if (lostFocus) $("paste").focus();
  if (blob) showKey(false);
}

function showKey(visible) {
  document.querySelector("main").dataset.view = visible ? "key" : "clip";
  $("share").setAttribute("aria-expanded", visible);
  $("share").textContent = visible ? "Hide" : "Show key";
  if (visible) say(""); // an old message would cover the warning about sharing the key
}

// The key and its QR code take turns.
function showQr(visible) {
  $("key").hidden = visible;
  $("qr").toggleAttribute("hidden", !visible);
  $("hint").textContent = visible ? "Scan with your phone." : "Enter this key on your other device.";
  $("swap").textContent = visible ? "Show key" : "Show QR code";
}

async function poll() {
  const res = await api("GET");
  if (res.status === 304) return;
  const blob = res.status === 204 ? null : await decrypt(session.key, await res.arrayBuffer());
  if (!blob && !clip) return;
  etag = blob && res.headers.get("ETag");
  await show(blob);
  say(blob ? "Received. Deletes 10 minutes after it was sent." : "Cleared or expired.");
}

const refresh = () =>
  inTurn(async () => {
    try {
      await poll();
      if ($("status").textContent === OFFLINE) say("Connected again.");
    } catch (err) {
      say(err.message);
    }
  });

// Someone scanned the code or typed the key. Phones rejoin each time they wake, so only the first one closes the key.
let joined = false;

function onJoined() {
  if (document.querySelector("main").dataset.view === "key") {
    if (!joined) showKey(false);
    say("Your other device is connected.");
  }
  joined = true;
}

// The socket only says "something changed" or "joined". If a network blocks it, tick() still refreshes every 15 seconds.
let socket;
let waiting = false; // a ping has had no answer yet

function connect() {
  waiting = false;
  socket = new WebSocket(`${location.origin.replace("http", "ws")}/api/clip`, ["clip", session.token]);
  socket.onopen = refresh;
  socket.onmessage = ({ data }) => {
    if (data === "pong") waiting = false;
    else if (data === "joined") onJoined();
    else refresh();
  };
}

function tick() {
  if (socket.readyState === WebSocket.OPEN && !waiting) {
    waiting = true;
    return socket.send("ping");
  }
  socket.onopen = socket.onmessage = null;
  socket.close();
  connect();
  refresh();
}

function send(blob) {
  if (!blob) return say("Nothing to paste. Copy some text or an image first.");
  say("Sending…");
  inTurn(async () => {
    try {
      const res = await api("PUT", await encrypt(session.key, blob));
      etag = res.headers.get("ETag");
      await show(blob);
      say("Sent. Deletes in 10 minutes.");
    } catch (err) {
      say(`Not sent. ${err.message}`);
    }
  });
}

const textBlob = (text) => text && new Blob([text], { type: "text/plain" });

// Text wins over images: Word and Excel put a picture of the text on the clipboard too.
function onPaste(event) {
  event.preventDefault();
  const image = [...event.clipboardData.files].find((f) => f.type.startsWith("image/"));
  send(textBlob(event.clipboardData.getData("text/plain")) || image);
}

async function onPasteButton() {
  let blob;
  try {
    const items = await navigator.clipboard.read();
    const get = async (match) => {
      for (const item of items) {
        const type = item.types.find(match);
        if (type) return item.getType(type);
      }
    };
    const text = await (await get((t) => t === "text/plain"))?.text();
    blob = textBlob(text) || (await get((t) => t.startsWith("image/")));
  } catch {
    // Safari asks with its own small Paste bubble, and a tap anywhere else counts as no.
    // The phone's own Paste menu needs no permission, but only opens on something editable.
    $("hold").hidden = !TOUCH;
    return say(TOUCH ? "Not pasted. If a small Paste bubble appears, tap it, or use the line above." : "The browser blocked clipboard access. Allow it for this site, or press Ctrl+V (⌘V on a Mac).");
  }
  send(blob);
}

// Browsers only accept PNG when writing images to the clipboard.
async function toPng(blob) {
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("PNG failed"))), "image/png"));
}

async function onCopy() {
  try {
    if (clip.type === "text/plain") await navigator.clipboard.writeText($("text").textContent);
    else await navigator.clipboard.write([new ClipboardItem({ "image/png": toPng(clip) })]);
    say("Copied.");
  } catch {
    say(`The browser blocked copying. Select the text, or ${TOUCH ? "press and hold" : "right-click"} the image, and copy it.`);
  }
}

const onClear = () =>
  inTurn(async () => {
    try {
      await api("DELETE");
      etag = null;
      await show(null);
      say("Cleared.");
    } catch (err) {
      say(`Not cleared. ${err.message}`);
    }
  });

// Storage throws where a browser or company policy blocks it.
function remember() {
  try {
    if ($("remember").checked) localStorage.setItem("key", $("key").textContent);
    else localStorage.removeItem("key");
    return true;
  } catch {
    $("remember").checked = false;
    say("This browser doesn't allow saving the key.");
  }
}

function drawQr(link) {
  let rows;
  try {
    rows = qr(link);
  } catch {
    return ($("swap").hidden = true); // a very long hostname: typing the key still works
  }
  const squares = rows.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")));
  $("qr").firstElementChild.setAttribute("d", squares.join(""));
}

async function open(typed, isNew = false) {
  typed = tidy(typed);
  $("open").disabled = $("create").disabled = true;
  say("Opening…");
  try {
    session = await derive(typed);
    say("");
    await poll();
  } catch (err) {
    $("open").disabled = $("create").disabled = false;
    $("typed").value = typed; // so Open can simply be pressed again
    say(err.message);
    return;
  }
  $("key").textContent = typed;
  $("note").replaceWith($("status")); // starts beside the key field, then lives in the footer
  // After the #, the key is never sent to the server.
  drawQr(`${location.origin}/#${typed}`);
  showQr(false);
  $("login").remove();
  if ($("remember").checked) remember();
  $("remember").addEventListener("change", () => {
    if (remember()) say($("remember").checked ? "Remembered. Not for shared computers." : "Forgotten. You'll need the key next time.");
  });
  if (!clip) showKey(isNew);
  $(clip ? "copy" : "paste").focus();
  document.addEventListener("paste", onPaste);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    refresh();
    tick(); // phones drop the socket while locked, so reconnect now instead of within 15 seconds
  });
  connect();
  setInterval(tick, 15_000);
}

$("login").addEventListener("submit", (event) => {
  event.preventDefault();
  const typed = $("typed").value;
  if (isKey(typed)) return open(typed);
  say("That key isn't right. Check it for typos, or create a new one.");
  $("typed").select();
});
$("create").addEventListener("click", () => open(newKey(), true));
$("reveal").addEventListener("click", () => {
  const visible = $("typed").type === "password";
  $("typed").type = visible ? "text" : "password";
  $("reveal").textContent = visible ? "Hide" : "Show";
  $("reveal").setAttribute("aria-label", visible ? "Hide key" : "Show key");
});
$("share").addEventListener("click", () => showKey(document.querySelector("main").dataset.view === "clip"));
$("swap").addEventListener("click", () => showQr($("qr").hasAttribute("hidden")));
$("paste").addEventListener("click", onPasteButton);
$("hold").addEventListener("beforeinput", (event) => event.preventDefault()); // for pasting, not typing; onPaste does the rest
$("copy").addEventListener("click", onCopy);
$("clear").addEventListener("click", onClear);

// A scanned link carries the key after the #. Otherwise use the remembered one.
let saved;
try {
  saved = localStorage.getItem("key");
} catch {}
const linked = location.hash.slice(1);
if (linked) history.replaceState(null, "", "/"); // don't leave the key in the address bar or history
addEventListener("hashchange", () => location.reload()); // a link opened in a tab that is already here

if (linked && !isKey(linked)) say("That link's key isn't right. Scan it again, or type the key.");
else if (linked || (saved && isKey(saved))) {
  $("remember").checked = saved === (linked || saved);
  await open(linked || saved);
  if (linked && !$("login")) say("Connected from a link. If someone else sent it, they can read what you paste here.");
}
