# twopaste

**[Open twopaste](https://twopaste.pages.dev)**

Copy on one device, paste on another. A minimal, encrypted clipboard for text and images, with no accounts and nothing to install.

## Use it

1. On the first device, choose **Create a new key**.
2. Enter that key on the second device, or choose **Show QR code** and scan it with a phone.
3. Paste on either one, then choose **Copy** on the other.

It holds one item at a time. Each item is deleted after 10 minutes, or when you choose **Clear**. Tick **Remember on this device** to skip the key next time; untick it under **Show key** to forget it. Without it, reloading the page forgets the key. A lost key can't be recovered.

## Security

- Your browser turns the key into two secrets (PBKDF2, 600,000 rounds). One encrypts your items with AES-GCM and never leaves the browser. The other tells the server which clipboard to open.
- The server stores only encrypted data. It never receives the key or your content.
- Anyone who has the key can read, replace and clear that clipboard. The QR code contains the key, so treat a picture of it the same way.
- A remembered key is saved unencrypted in that browser. Don't use it on shared computers.
- The QR link carries the key after the `#`, which browsers don't send to the server, and the page removes it from the address bar.
- It can't protect against software that watches the screen or clipboard on your device, or against a server that has been changed to send a different page.

Check your employer's rules before moving work data between devices.

## Limits

| What | Limit |
|---|---|
| Item size | 10 MB |
| Live connections per key | 10 |
| Pastes per network | 30 a minute |
| All requests per network | 300 a minute |

If a network blocks WebSockets, updates still arrive within about 15 seconds.

## Deploy

Cloudflare Pages serves the page and passes requests to a Worker, which stores items in a Durable Object. There are no secrets to set. You need Node.js 22.19 or newer.

```sh
npm install
npx wrangler login
npx wrangler pages project create twopaste --production-branch main
npm run deploy
```

Create the Pages project only once. If you rename the Worker in `wrangler.jsonc`, change `service` in `pages/wrangler.jsonc` to match.

The free plan allows 100,000 requests a day, and one determined visitor could use that up. Before sharing a public copy widely, put it on your own domain with a Cloudflare rate-limiting rule, or use a paid plan.

## Code

- `public/app.js`: the page
- `public/crypto.js`: keys and encryption, shared with the tests
- `public/qr.js`: the QR code
- `public/fonts/`: Schibsted Grotesk and Geist Mono, under the Open Font License
- `public/_headers`: security headers
- `src/worker.js`: the server
- `pages/`: the Pages setup that connects the page to the server
- `portal.test.js`: tests
