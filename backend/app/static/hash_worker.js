const HASH_CHUNK_BYTES = 4 * 1024 * 1024;

self.onmessage = async (event) => {
  const file = event.data?.file;
  if (!file) {
    self.postMessage({ type: "error", message: "No file provided." });
    return;
  }

  try {
    const hasher = new Sha256();
    let offset = 0;
    while (offset < file.size) {
      const chunk = file.slice(offset, offset + HASH_CHUNK_BYTES);
      const buffer = await chunk.arrayBuffer();
      hasher.update(new Uint8Array(buffer));
      offset += chunk.size;
      self.postMessage({
        type: "progress",
        progress: Math.min(1, offset / file.size),
      });
    }
    self.postMessage({ type: "done", sha256: hasher.digestHex() });
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : "Could not hash that file.",
    });
  }
};

class Sha256 {
  constructor() {
    this._buffer = new Uint8Array(0);
    this._bytesHashed = 0;
    this._hash = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
      0x5be0cd19,
    ]);
  }

  update(chunk) {
    const merged = new Uint8Array(this._buffer.length + chunk.length);
    merged.set(this._buffer);
    merged.set(chunk, this._buffer.length);
    const completeLength = merged.length - (merged.length % 64);
    for (let offset = 0; offset < completeLength; offset += 64) {
      this._compress(merged.subarray(offset, offset + 64));
    }
    this._buffer = merged.subarray(completeLength);
    this._bytesHashed += chunk.length;
  }

  digestHex() {
    const bitLength = this._bytesHashed * 8;
    const paddingLength = this._buffer.length < 56 ? 56 - this._buffer.length : 120 - this._buffer.length;
    const tail = new Uint8Array(this._buffer.length + paddingLength + 8);
    tail.set(this._buffer);
    tail[this._buffer.length] = 0x80;
    const view = new DataView(tail.buffer);
    view.setUint32(tail.length - 4, bitLength, false);
    for (let offset = 0; offset < tail.length; offset += 64) {
      this._compress(tail.subarray(offset, offset + 64));
    }
    return Array.from(this._hash)
      .map((word) => word.toString(16).padStart(8, "0"))
      .join("");
  }

  _compress(chunk) {
    const words = new Uint32Array(64);
    const view = new DataView(chunk.buffer, chunk.byteOffset, 64);
    for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(index * 4, false);
    for (let index = 16; index < 64; index += 1) {
      const s0 = rotateRight(words[index - 15], 7) ^ rotateRight(words[index - 15], 18) ^ (words[index - 15] >>> 3);
      const s1 = rotateRight(words[index - 2], 17) ^ rotateRight(words[index - 2], 19) ^ (words[index - 2] >>> 10);
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = this._hash;
    for (let index = 0; index < 64; index += 1) {
      const S1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[index] + words[index]) >>> 0;
      const S0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this._hash[0] = (this._hash[0] + a) >>> 0;
    this._hash[1] = (this._hash[1] + b) >>> 0;
    this._hash[2] = (this._hash[2] + c) >>> 0;
    this._hash[3] = (this._hash[3] + d) >>> 0;
    this._hash[4] = (this._hash[4] + e) >>> 0;
    this._hash[5] = (this._hash[5] + f) >>> 0;
    this._hash[6] = (this._hash[6] + g) >>> 0;
    this._hash[7] = (this._hash[7] + h) >>> 0;
  }
}

function rotateRight(value, bits) {
  return (value >>> bits) | (value << (32 - bits));
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
