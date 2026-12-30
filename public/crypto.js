// Shared by the page and the test.
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789"; // 31, no look-alikes (i, l, o, 0, 1)
const LENGTH = 16;
const clean = (key) => key.toLowerCase().replace(/[^a-z0-9]/g, "");
export const tidy = (key) => clean(key).match(/.{1,4}/g).join("-");

// The last letter is a check digit: it catches typos and most made-up keys.
const checksum = (letters) => [...letters].reduce((sum, c, i) => sum + (i + 1) * LETTERS.indexOf(c), 0) % 31;

export function newKey() {
  let random = "";
  while (random.length < LENGTH - 1) {
    const byte = crypto.getRandomValues(new Uint8Array(1))[0];
    if (byte < 248) random += LETTERS[byte % 31]; // 248 = 8 * 31, keeps every letter equally likely
  }
  const last = [...LETTERS].find((c) => checksum(random + c) === 0);
  return tidy(random + last);
}

export function isKey(key) {
  const letters = clean(key);
  const varied = new Set(letters).size >= 5; // "aaaa-aaaa-aaaa-aaaa" passes the checksum
  return letters.length === LENGTH && varied && [...letters].every((c) => LETTERS.includes(c)) && checksum(letters) === 0;
}

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

// One typed key, two independent secrets: `key` never leaves the browser, `token` picks the clipboard.
// A fixed salt is fine because typed keys are always random (see isKey).
export async function derive(typed) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(clean(typed)), "PBKDF2", false, ["deriveBits"]);
  const params = { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode("twopaste/v1"), iterations: 600_000 };
  const bits = new Uint8Array(await crypto.subtle.deriveBits(params, base, 512));
  const key = await crypto.subtle.importKey("raw", bits.slice(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { key, token: hex(bits.slice(32)) };
}

// Layout: 12-byte IV, then encrypted "<mime type>\n<content>".
export async function encrypt(key, blob) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = await new Blob([blob.type, "\n", blob]).arrayBuffer();
  return new Blob([iv, await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain)]);
}

export async function decrypt(key, buffer) {
  const iv = new Uint8Array(buffer, 0, 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, new Uint8Array(buffer, 12)));
  const split = plain.indexOf(10);
  return new Blob([plain.slice(split + 1)], { type: new TextDecoder().decode(plain.slice(0, split)) });
}
