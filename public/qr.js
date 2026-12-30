// A QR encoder for one job: a short link. Always version 4-L (33x33 squares), byte mode, mask 0.
// shortcut: holds 78 bytes, so a hostname of up to 49 letters; use a bigger version if yours is longer.
const SIZE = 33;
const DATA = 80; // bytes of content, then 20 bytes of error correction

// Multiplication in the number field QR error correction uses.
function mul(a, b) {
  let out = 0;
  for (; b; b >>= 1) {
    if (b & 1) out ^= a;
    a = (a << 1) ^ (a & 128 ? 0x11d : 0);
  }
  return out;
}

function encode(text) {
  const bytes = [...new TextEncoder().encode(text)];
  if (bytes.length > DATA - 2) throw new Error("Link too long for this QR code");
  const half = [4, bytes.length >> 4, bytes.length & 15, ...bytes.flatMap((b) => [b >> 4, b & 15]), 0];
  const out = [];
  for (let i = 0; i < half.length; i += 2) out.push((half[i] << 4) | half[i + 1]);
  for (let pad = 0xec; out.length < DATA; pad ^= 0xec ^ 0x11) out.push(pad);

  let generator = [1];
  for (let i = 0, root = 1; i < 20; i++, root = mul(root, 2))
    generator = [...generator, 0].map((c, j) => c ^ mul(generator[j - 1] ?? 0, root));
  const check = Array(20).fill(0);
  for (const byte of out) {
    const factor = byte ^ check.shift();
    check.push(0);
    for (let j = 0; j < 20; j++) check[j] ^= mul(generator[j + 1], factor);
  }
  return [...out, ...check];
}

// Returns rows of true (dark) and false (light).
export function qr(text) {
  const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
  const square = (cx, cy, radius, light) => {
    for (let y = cy - radius; y <= cy + radius; y++)
      for (let x = cx - radius; x <= cx + radius; x++)
        if (grid[y]?.[x] === null) grid[y][x] = !light.includes(Math.max(Math.abs(x - cx), Math.abs(y - cy)));
  };
  square(3, 3, 4, [2, 4]);
  square(SIZE - 4, 3, 4, [2, 4]);
  square(3, SIZE - 4, 4, [2, 4]);
  square(26, 26, 2, [1]);
  for (let i = 8; i < SIZE - 8; i++) grid[6][i] = grid[i][6] = i % 2 === 0;

  const format = 0x77c4; // level L with mask 0, from the QR standard's table
  for (let i = 0; i < 15; i++) {
    const dark = ((format >> i) & 1) === 1;
    if (i < 8) grid[i < 6 ? i : i + 1][8] = grid[8][SIZE - 1 - i] = dark;
    else (grid[8][i === 8 ? 7 : 14 - i] = dark), (grid[SIZE - 15 + i][8] = dark);
  }
  grid[SIZE - 8][8] = true;

  const bytes = encode(text);
  let bit = 0;
  for (let right = SIZE - 1; right > 0; right -= 2) {
    if (right === 6) right--; // skip the timing column
    const up = ((right + 1) & 2) === 0;
    for (let i = 0; i < SIZE; i++) {
      const y = up ? SIZE - 1 - i : i;
      for (const x of [right, right - 1]) {
        if (grid[y][x] !== null) continue;
        const on = (bytes[bit >> 3] >> (7 - (bit & 7))) & 1;
        grid[y][x] = (on === 1) !== ((x + y) % 2 === 0);
        bit++;
      }
    }
  }
  return grid;
}
