# twopaste

End-to-end encrypted clipboard for text and images, shared between devices with one key. No accounts.

**[twopaste.pages.dev](https://twopaste.pages.dev)**

## How it works

Vanilla JS on Cloudflare Pages, which forwards `/api/clip` to a Worker. Each clipboard is one SQLite-backed Durable Object. There are no runtime dependencies.

1. The browser generates a 16-character key: 15 random characters (about 74 bits) and a check character.
2. PBKDF2-SHA-256 (600,000 rounds) turns it into an AES-256-GCM key, which stays in the browser, and a 256-bit token, which names the Durable Object and authorizes requests.
3. Items are encrypted in the browser, MIME type included, and stored in 1 MB chunks. An alarm deletes them after 10 minutes.
4. A WebSocket tells other devices to refetch. Polling every 15 seconds covers networks that block it.

## API

`/api/clip`, with `Authorization: Bearer <token>`

| Method | Action |
|---|---|
| `GET` | Return the ciphertext, `204` if empty, or `304` if the `ETag` matches |
| `PUT` | Replace the item |
| `DELETE` | Clear it |
| `GET` + `Upgrade: websocket` | Get change notifications; the token goes in `Sec-WebSocket-Protocol` |

Limits: 10 MB per item, 10 sockets per key, and per IP 300 requests and 30 writes a minute.

## Security

- The server sees only ciphertext, its size and timing, the token and the client IP.
- Anyone with the key, or its QR code, can read, replace and clear the clipboard.
- The QR link carries the key in the URL fragment, which is never sent to the server.
- **Remember on this device** stores the key unencrypted in `localStorage`.
- You have to trust whoever hosts the page: a modified page could leak the key.

## Develop

Needs Node.js 22.19 or newer.

```sh
npm install
npm run dev
npm test
```

## Deploy

```sh
npx wrangler login
npx wrangler pages project create twopaste --production-branch main  # first time only
npm run deploy
```

If you rename the Worker in `wrangler.jsonc`, update `service` in `pages/wrangler.jsonc`.

Fonts: Schibsted Grotesk and Geist Mono, under the [Open Font License](public/fonts/OFL.txt).
