// news-image-20261205 — "THE WORLD IN ONE DAY", Saturday 5 December 2026.
// Fresh code written for this edition only. Draws a 1024x1024 news front page
// with a real TTF rasterizer (anti-aliased text, no pixel font) and writes
// entry.png deterministically (two runs -> byte-identical bytes).
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const W = 1024;
const H = 1024;

// ---------------------------------------------------------------------------
// Canvas: plain RGB buffer + primitive drawing
// ---------------------------------------------------------------------------
type RGB = [number, number, number];

const canvas = new Uint8Array(W * H * 3);

function fillAll(c: RGB): void {
  for (let i = 0; i < W * H; i++) {
    canvas[i * 3] = c[0];
    canvas[i * 3 + 1] = c[1];
    canvas[i * 3 + 2] = c[2];
  }
}

function setPx(x: number, y: number, c: RGB): void {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  if (CLIP && (x < CLIP[0] || x >= CLIP[2] || y < CLIP[1] || y >= CLIP[3])) return;
  const i = (y * W + x) * 3;
  canvas[i] = c[0];
  canvas[i + 1] = c[1];
  canvas[i + 2] = c[2];
}

// optional clip rectangle (exclusive upper bounds) for scene drawing
let CLIP: [number, number, number, number] | null = null;
function setClip(x0: number, y0: number, x1: number, y1: number): void {
  CLIP = [x0, y0, x1, y1];
}
function clearClip(): void {
  CLIP = null;
}

function blendPx(x: number, y: number, c: RGB, a: number): void {
  // a: 0..255 coverage of the source colour over the destination
  if (a <= 0) return;
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  if (CLIP && (x < CLIP[0] || x >= CLIP[2] || y < CLIP[1] || y >= CLIP[3])) return;
  const i = (y * W + x) * 3;
  if (a >= 255) {
    canvas[i] = c[0];
    canvas[i + 1] = c[1];
    canvas[i + 2] = c[2];
    return;
  }
  const ia = 255 - a;
  canvas[i] = (c[0] * a + canvas[i] * ia) >> 8;
  canvas[i + 1] = (c[1] * a + canvas[i + 1] * ia) >> 8;
  canvas[i + 2] = (c[2] * a + canvas[i + 2] * ia) >> 8;
}

function rect(x: number, y: number, w: number, h: number, c: RGB): void {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(W, Math.round(x + w));
  const y1 = Math.min(H, Math.round(y + h));
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) setPx(xx, yy, c);
  }
}

function rectAlpha(x: number, y: number, w: number, h: number, c: RGB, a: number): void {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(W, Math.round(x + w));
  const y1 = Math.min(H, Math.round(y + h));
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) blendPx(xx, yy, c, a);
  }
}

function hline(x0: number, x1: number, y: number, c: RGB): void {
  const yy = Math.round(y);
  for (let x = Math.round(x0); x <= Math.round(x1); x++) setPx(x, yy, c);
}

function vline(x: number, y0: number, y1: number, c: RGB): void {
  const xx = Math.round(x);
  for (let y = Math.round(y0); y <= Math.round(y1); y++) setPx(xx, y, c);
}

function line(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.max(Math.abs(dx), Math.abs(dy));
  if (steps === 0) {
    setPx(Math.round(x0), Math.round(y0), c);
    return;
  }
  for (let i = 0; i <= steps; i++) {
    setPx(Math.round(x0 + (dx * i) / steps), Math.round(y0 + (dy * i) / steps), c);
  }
}

function circle(cx: number, cy: number, r: number, c: RGB): void {
  const rr = Math.round(r);
  for (let y = -rr; y <= rr; y++) {
    const dx = Math.floor(Math.sqrt(rr * rr - y * y));
    for (let x = -dx; x <= dx; x++) setPx(Math.round(cx) + x, Math.round(cy) + y, c);
  }
}

function ring(cx: number, cy: number, r: number, c: RGB): void {
  const rr = Math.round(r);
  for (let a = 0; a < 360; a += 2) {
    const t = (a * Math.PI) / 180;
    setPx(Math.round(cx + rr * Math.cos(t)), Math.round(cy + rr * Math.sin(t)), c);
  }
}

// Fill a polygon (non-zero winding, scanline). pts: flat [x0,y0,x1,y1,...]
function poly(pts: number[], c: RGB): void {
  const n = pts.length / 2;
  if (n < 3) return;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    minY = Math.min(minY, pts[i * 2 + 1]);
    maxY = Math.max(maxY, pts[i * 2 + 1]);
  }
  for (let y = Math.max(0, Math.floor(minY)); y <= Math.min(H - 1, Math.ceil(maxY)); y++) {
    const yc = y + 0.5;
    const xs: number[] = [];
    for (let i = 0; i < n; i++) {
      const x0 = pts[i * 2];
      const y0 = pts[i * 2 + 1];
      const x1 = pts[((i + 1) % n) * 2];
      const y1 = pts[((i + 1) % n) * 2 + 1];
      if ((y0 <= yc && y1 > yc) || (y1 <= yc && y0 > yc)) {
        xs.push(x0 + ((yc - y0) * (x1 - x0)) / (y1 - y0));
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xa = Math.max(0, Math.ceil(xs[i]));
      const xb = Math.min(W - 1, Math.floor(xs[i + 1]));
      for (let x = xa; x <= xb; x++) setPx(x, y, c);
    }
  }
}

function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB): void {
  for (let y = -Math.ceil(ry); y <= Math.ceil(ry); y++) {
    const t = 1 - (y * y) / (ry * ry);
    if (t < 0) continue;
    const dx = Math.floor(rx * Math.sqrt(t));
    for (let x = -dx; x <= dx; x++) setPx(Math.round(cx) + x, Math.round(cy) + y, c);
  }
}

// ---------------------------------------------------------------------------
// PNG encoder (deterministic: fixed filter 0, zlib level 9, no timestamps)
// ---------------------------------------------------------------------------
const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}

function encodePNG(): Buffer {
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 3)] = 0;
    raw.set(canvas.subarray(y * W * 3, (y + 1) * W * 3), y * (1 + W * 3) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// TTF parser + anti-aliased rasterizer (3x3 supersampling)
// ---------------------------------------------------------------------------
type GlyphPoint = { x: number; y: number; on: boolean };
type GlyphOutline = { contours: GlyphPoint[][]; xMin: number; yMin: number; xMax: number; yMax: number };

class Font {
  name: string;
  upm: number;
  numGlyphs: number;
  cmap4: Buffer | null = null;
  cmap12: Buffer | null = null;
  loca: Buffer;
  locaFmt: number;
  glyf: Buffer;
  hmtx: Buffer;
  numHMetrics: number;
  private glyphCache = new Map<string, GlyphBitmap>();
  private outlineCache = new Map<number, GlyphOutline | null>();

  constructor(buf: Buffer, name: string) {
    this.name = name;
    const numTables = buf.readUInt16BE(4);
    const tables = new Map<string, { off: number; len: number }>();
    for (let i = 0; i < numTables; i++) {
      const o = 12 + i * 16;
      const tag = buf.toString("ascii", o, o + 4);
      tables.set(tag, { off: buf.readUInt32BE(o + 8), len: buf.readUInt32BE(o + 12) });
    }
    const req = (t: string): { off: number; len: number } => {
      const v = tables.get(t);
      if (!v) throw new Error("missing table " + t + " in " + name);
      return v;
    };
    const head = req("head");
    this.upm = buf.readUInt16BE(head.off + 18);
    this.locaFmt = buf.readInt16BE(head.off + 50);
    const maxp = req("maxp");
    this.numGlyphs = buf.readUInt16BE(maxp.off + 4);
    const hhea = req("hhea");
    this.numHMetrics = buf.readUInt16BE(hhea.off + 34);
    const hmtxT = req("hmtx");
    this.hmtx = buf.subarray(hmtxT.off, hmtxT.off + hmtxT.len);
    const locaT = req("loca");
    this.loca = buf.subarray(locaT.off, locaT.off + locaT.len);
    const glyfT = req("glyf");
    this.glyf = buf.subarray(glyfT.off, glyfT.off + glyfT.len);
    // cmap: prefer format 4, fall back to format 12
    const cmapT = req("cmap");
    const cmap = buf.subarray(cmapT.off, cmapT.off + cmapT.len);
    const nSub = cmap.readUInt16BE(2);
    for (let i = 0; i < nSub; i++) {
      const platform = cmap.readUInt16BE(4 + i * 8);
      const encoding = cmap.readUInt16BE(6 + i * 8);
      const subOff = cmap.readUInt32BE(8 + i * 8);
      const fmt = cmap.readUInt16BE(subOff);
      if (fmt === 4 && (platform === 3 || platform === 0)) {
        this.cmap4 = cmap.subarray(subOff);
      } else if (fmt === 12 && !this.cmap12) {
        this.cmap12 = cmap.subarray(subOff);
      }
    }
    if (!this.cmap4 && !this.cmap12) throw new Error("no cmap 4/12 in " + name);
  }

  glyphIndex(code: number): number {
    if (this.cmap4) {
      const c = this.cmap4;
      const segCount = c.readUInt16BE(6) / 2;
      // binary search endCode array
      let lo = 0;
      let hi = segCount - 1;
      let seg = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const end = c.readUInt16BE(14 + mid * 2);
        if (code <= end) {
          seg = mid;
          hi = mid - 1;
        } else {
          lo = mid + 1;
        }
      }
      if (seg < 0) return 0;
      const start = c.readUInt16BE(16 + segCount * 2 + seg * 2);
      if (code < start) return 0;
      const delta = c.readInt16BE(16 + segCount * 4 + seg * 2);
      const rangeOff = c.readUInt16BE(16 + segCount * 6 + seg * 2);
      if (rangeOff === 0) return (code + delta) & 0xffff;
      const addr = 16 + segCount * 6 + seg * 2 + rangeOff + (code - start) * 2;
      const g = c.readUInt16BE(addr);
      return g === 0 ? 0 : (g + delta) & 0xffff;
    }
    // format 12
    const c = this.cmap12!;
    const nGroups = c.readUInt32BE(12);
    let lo = 0;
    let hi = nGroups - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const start = c.readUInt32BE(16 + mid * 12);
      const end = c.readUInt32BE(20 + mid * 12);
      if (code < start) hi = mid - 1;
      else if (code > end) lo = mid + 1;
      else return c.readUInt32BE(24 + mid * 12) + (code - start);
    }
    return 0;
  }

  advance(gid: number): number {
    const idx = Math.min(gid, this.numHMetrics - 1);
    return this.hmtx.readUInt16BE(idx * 4);
  }

  glyphOffset(gid: number): number {
    if (this.locaFmt === 0) return this.loca.readUInt16BE(gid * 2) * 2;
    return this.loca.readUInt32BE(gid * 4);
  }

  outline(gid: number): GlyphOutline | null {
    const cached = this.outlineCache.get(gid);
    if (cached !== undefined) return cached;
    const result = this.readOutline(gid, 0);
    this.outlineCache.set(gid, result);
    return result;
  }

  private readOutline(gid: number, depth: number): GlyphOutline | null {
    if (gid >= this.numGlyphs || depth > 4) return null;
    const o0 = this.glyphOffset(gid);
    const o1 = this.glyphOffset(gid + 1);
    if (o1 <= o0) return null;
    const g = this.glyf.subarray(o0, o1);
    const nContours = g.readInt16BE(0);
    if (nContours >= 0) {
      const xMin = g.readInt16BE(2);
      const yMin = g.readInt16BE(4);
      const xMax = g.readInt16BE(6);
      const yMax = g.readInt16BE(8);
      const endPts: number[] = [];
      for (let i = 0; i < nContours; i++) endPts.push(g.readUInt16BE(10 + i * 2));
      const nPoints = nContours === 0 ? 0 : endPts[endPts.length - 1] + 1;
      const instrLen = g.readUInt16BE(10 + nContours * 2);
      let p = 10 + nContours * 2 + 2 + instrLen;
      const flags: number[] = [];
      while (flags.length < nPoints) {
        const f = g[p++];
        flags.push(f);
        if (f & 0x08) {
          const rep = g[p++];
          for (let i = 0; i < rep; i++) flags.push(f);
        }
      }
      const xs: number[] = [];
      let x = 0;
      for (let i = 0; i < nPoints; i++) {
        const f = flags[i];
        if (f & 0x02) {
          const v = g[p++];
          x += f & 0x10 ? v : -v;
        } else if (!(f & 0x10)) {
          x += g.readInt16BE(p);
          p += 2;
        }
        xs.push(x);
      }
      const ys: number[] = [];
      let y = 0;
      for (let i = 0; i < nPoints; i++) {
        const f = flags[i];
        if (f & 0x04) {
          const v = g[p++];
          y += f & 0x20 ? v : -v;
        } else if (!(f & 0x20)) {
          y += g.readInt16BE(p);
          p += 2;
        }
        ys.push(y);
      }
      const contours: GlyphPoint[][] = [];
      let start = 0;
      for (const end of endPts) {
        const pts: GlyphPoint[] = [];
        for (let i = start; i <= end; i++) {
          pts.push({ x: xs[i], y: ys[i], on: (flags[i] & 0x01) !== 0 });
        }
        contours.push(pts);
        start = end + 1;
      }
      return { contours, xMin, yMin, xMax, yMax };
    }
    // Composite glyph
    let p = 10;
    let xMin = Infinity;
    let yMin = Infinity;
    let xMax = -Infinity;
    let yMax = -Infinity;
    const contours: GlyphPoint[][] = [];
    let more = true;
    while (more) {
      const flags = g.readUInt16BE(p);
      const compGid = g.readUInt16BE(p + 2);
      p += 4;
      let dx = 0;
      let dy = 0;
      if (flags & 0x0001) {
        dx = g.readInt16BE(p);
        dy = g.readInt16BE(p + 2);
        p += 4;
      } else {
        dx = g.readInt8(p);
        dy = g.readInt8(p + 1);
        p += 2;
      }
      let a = 1;
      let b = 0;
      let cc = 0;
      let d = 1;
      if (flags & 0x0008) {
        a = g.readInt16BE(p) / 16384;
        d = a;
        p += 2;
      } else if (flags & 0x0040) {
        a = g.readInt16BE(p) / 16384;
        d = g.readInt16BE(p + 2) / 16384;
        p += 4;
      } else if (flags & 0x0080) {
        a = g.readInt16BE(p) / 16384;
        b = g.readInt16BE(p + 2) / 16384;
        cc = g.readInt16BE(p + 4) / 16384;
        d = g.readInt16BE(p + 6) / 16384;
        p += 8;
      }
      const child = this.readOutline(compGid, depth + 1);
      if (child) {
        for (const contour of child.contours) {
          contours.push(
            contour.map((pt) => ({
              x: pt.x * a + pt.y * cc + dx,
              y: pt.x * b + pt.y * d + dy,
              on: pt.on,
            })),
          );
        }
        xMin = Math.min(xMin, child.xMin * a + dx);
        yMin = Math.min(yMin, child.yMin * d + dy);
        xMax = Math.max(xMax, child.xMax * a + dx);
        yMax = Math.max(yMax, child.yMax * d + dy);
      }
      more = (flags & 0x0020) !== 0;
    }
    if (contours.length === 0) return null;
    return {
      contours,
      xMin: Math.floor(xMin),
      yMin: Math.floor(yMin),
      xMax: Math.ceil(xMax),
      yMax: Math.ceil(yMax),
    };
  }
}

type GlyphBitmap = {
  w: number; // output pixels wide
  h: number; // output pixels tall
  x0: number; // left edge in output pixels relative to pen x
  y0: number; // top edge in output pixels relative to baseline
  alpha: Uint8Array; // w*h, 0..255
  adv: number; // advance in output pixels
};

const SS = 3; // supersampling factor

// Flatten one contour into line segments (font units).
function contourSegments(pts: GlyphPoint[]): { x0: number; y0: number; x1: number; y1: number }[] {
  const segs: { x0: number; y0: number; x1: number; y1: number }[] = [];
  if (pts.length === 0) return segs;
  // Expand: insert implied on-curve points between consecutive off-curve points.
  const exp: GlyphPoint[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const cur = pts[i];
    const nxt = pts[(i + 1) % n];
    exp.push(cur);
    if (!cur.on && !nxt.on) {
      exp.push({ x: (cur.x + nxt.x) / 2, y: (cur.y + nxt.y) / 2, on: true });
    }
  }
  // Start point: if first expanded point is off-curve, start at midpoint with last.
  let start: GlyphPoint;
  let idx = 0;
  if (!exp[0].on) {
    const last = exp[exp.length - 1];
    start = last.on ? last : { x: (last.x + exp[0].x) / 2, y: (last.y + exp[0].y) / 2, on: true };
    idx = 0;
  } else {
    start = exp[0];
    idx = 1;
  }
  let cur = start;
  let i = idx;
  const total = exp.length;
  let guard = 0;
  while (guard++ < total + 2) {
    const pt = exp[i % total];
    if (pt.on) {
      segs.push({ x0: cur.x, y0: cur.y, x1: pt.x, y1: pt.y });
      cur = pt;
      i++;
      if (i % total === idx % total && guard > 1) break;
      if (cur === start && i > idx) break;
    } else {
      const nxt = exp[(i + 1) % total];
      // quadratic cur -> pt -> nxt (nxt must be on-curve after expansion)
      const steps = 10;
      let px = cur.x;
      let py = cur.y;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const mt = 1 - t;
        const qx = mt * mt * cur.x + 2 * mt * t * pt.x + t * t * nxt.x;
        const qy = mt * mt * cur.y + 2 * mt * t * pt.y + t * t * nxt.y;
        segs.push({ x0: px, y0: py, x1: qx, y1: qy });
        px = qx;
        py = qy;
      }
      cur = nxt;
      i += 2;
      if (cur === start) break;
    }
    if (i - idx >= total) break;
  }
  return segs;
}

function rasterizeGlyph(font: Font, code: number, size: number): GlyphBitmap {
  const key = font.name + ":" + size + ":" + code;
  const cached = font["glyphCache"].get(key);
  if (cached) return cached;
  const gid = font.glyphIndex(code);
  const adv = (font.advance(gid) / font.upm) * size;
  const outline = font.outline(gid);
  if (!outline) {
    const empty: GlyphBitmap = { w: 0, h: 0, x0: 0, y0: 0, alpha: new Uint8Array(0), adv };
    font["glyphCache"].set(key, empty);
    return empty;
  }
  const scale = size / font.upm;
  const x0 = Math.floor(outline.xMin * scale);
  const x1 = Math.ceil(outline.xMax * scale);
  const y0 = Math.floor(-outline.yMax * scale); // top, relative to baseline
  const y1 = Math.ceil(-outline.yMin * scale); // bottom
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  // Collect segments in supersampled pixel space (origin at glyph bbox top-left).
  const segs: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const contour of outline.contours) {
    for (const s of contourSegments(contour)) {
      segs.push({
        x0: (s.x0 * scale - x0) * SS,
        y0: (-s.y0 * scale - y0) * SS,
        x1: (s.x1 * scale - x0) * SS,
        y1: (-s.y1 * scale - y0) * SS,
      });
    }
  }
  const sw = w * SS;
  const sh = h * SS;
  const cov = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    const yc = y + 0.5;
    const xs: { x: number; dir: number }[] = [];
    for (const s of segs) {
      if ((s.y0 <= yc && s.y1 > yc) || (s.y1 <= yc && s.y0 > yc)) {
        const t = (yc - s.y0) / (s.y1 - s.y0);
        xs.push({ x: s.x0 + t * (s.x1 - s.x0), dir: s.y1 > s.y0 ? 1 : -1 });
      }
    }
    if (xs.length === 0) continue;
    xs.sort((a, b) => a.x - b.x);
    let winding = 0;
    for (let i = 0; i < xs.length; i++) {
      winding += xs[i].dir;
      if (winding !== 0 && i + 1 < xs.length) {
        const xa = xs[i].x;
        const xb = xs[i + 1].x;
        if (xb <= xa) continue;
        const px0 = Math.max(0, Math.floor(xa));
        const px1 = Math.min(sw, Math.ceil(xb));
        for (let x = px0; x < px1; x++) {
          const ov = Math.min(x + 1, xb) - Math.max(x, xa);
          if (ov > 0) cov[y * sw + x] += ov;
        }
      }
    }
  }
  // Box-downsample SSxSS -> one alpha per output pixel.
  const alpha = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          sum += cov[(y * SS + dy) * sw + x * SS + dx];
        }
      }
      alpha[y * w + x] = Math.min(255, Math.round((sum / (SS * SS)) * 255));
    }
  }
  const bmp: GlyphBitmap = { w, h, x0, y0, alpha, adv };
  font["glyphCache"].set(key, bmp);
  return bmp;
}

// ---------------------------------------------------------------------------
// Text engine
// ---------------------------------------------------------------------------
function textWidth(font: Font, size: number, text: string, tracking = 0): number {
  let w = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    w += rasterizeGlyph(font, code, size).adv + tracking;
  }
  if (text.length > 0) w -= tracking;
  return w;
}

function drawText(
  font: Font,
  size: number,
  text: string,
  x: number,
  baselineY: number,
  color: RGB,
  tracking = 0,
): void {
  let penX = x;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    const g = rasterizeGlyph(font, code, size);
    if (g.w > 0) {
      for (let gy = 0; gy < g.h; gy++) {
        for (let gx = 0; gx < g.w; gx++) {
          const a = g.alpha[gy * g.w + gx];
          if (a > 0) blendPx(Math.round(penX) + g.x0 + gx, Math.round(baselineY) + g.y0 + gy, color, a);
        }
      }
    }
    penX += g.adv + tracking;
  }
}

function drawTextCentered(
  font: Font,
  size: number,
  text: string,
  cx: number,
  baselineY: number,
  color: RGB,
  tracking = 0,
): void {
  const w = textWidth(font, size, text, tracking);
  drawText(font, size, text, cx - w / 2, baselineY, color, tracking);
}

function drawTextRight(
  font: Font,
  size: number,
  text: string,
  rx: number,
  baselineY: number,
  color: RGB,
  tracking = 0,
): void {
  const w = textWidth(font, size, text, tracking);
  drawText(font, size, text, rx - w, baselineY, color, tracking);
}

// Word-wrap: returns lines that fit maxWidth. Long words are hard-split.
function wrapText(font: Font, size: number, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    const trial = cur === "" ? word : cur + " " + word;
    if (textWidth(font, size, trial) <= maxWidth) {
      cur = trial;
    } else {
      if (cur !== "") lines.push(cur);
      // word alone too wide: hard-split it
      let w = word;
      while (textWidth(font, size, w) > maxWidth && w.length > 1) {
        let cut = w.length - 1;
        while (cut > 1 && textWidth(font, size, w.slice(0, cut)) > maxWidth) cut--;
        lines.push(w.slice(0, cut));
        w = w.slice(cut);
      }
      cur = w;
    }
  }
  if (cur !== "") lines.push(cur);
  return lines;
}

// Fit text into maxLines: shrink size step by step; if still too long, truncate
// the last line with an ellipsis.
function fitText(
  font: Font,
  size: number,
  minSize: number,
  text: string,
  maxWidth: number,
  maxLines: number,
): { lines: string[]; size: number } {
  let s = size;
  while (s > minSize) {
    const lines = wrapText(font, s, text, maxWidth);
    if (lines.length <= maxLines) return { lines, size: s };
    s -= 0.5;
  }
  let lines = wrapText(font, s, text, maxWidth);
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    let last = lines[lines.length - 1];
    while (last.length > 0 && textWidth(font, s, last + "…") > maxWidth) {
      last = last.slice(0, -1);
    }
    lines[lines.length - 1] = last + "…";
  }
  return { lines, size: s };
}

// ---------------------------------------------------------------------------
// Colours
// ---------------------------------------------------------------------------
const PAPER: RGB = [247, 243, 234];
const CARD: RGB = [255, 255, 255];
const INK: RGB = [26, 26, 26];
const MUTED: RGB = [90, 86, 76];
const RED: RGB = [185, 28, 28];
const DARKRED: RGB = [153, 27, 27];
const LINE: RGB = [216, 210, 196];
const MAP_OCEAN: RGB = [220, 235, 245];
const MAP_LAND: RGB = [207, 227, 184];

const REGION_COLORS: Record<string, RGB> = {
  Europe: [37, 99, 235],
  "Middle East": [180, 83, 9],
  "East Asia": [220, 38, 38],
  "Southeast Asia": [13, 148, 136],
  "South Asia": [124, 58, 237],
  Africa: [21, 128, 61],
  "North America": [29, 78, 216],
  "Latin America": [234, 88, 12],
  Oceania: [8, 145, 178],
  Global: [71, 85, 105],
};

const TIER_COLORS: Record<string, RGB> = {
  CONFIRMED: [21, 128, 61],
  OFFICIAL: [29, 78, 216],
  REPORTED: [180, 83, 9],
  CLAIM: [185, 28, 28],
};

// ---------------------------------------------------------------------------
// Data: 11 lead cards
// ---------------------------------------------------------------------------
type Lead = {
  n: number;
  city: string;
  topic: string;
  region: string;
  headline: string;
  body: string;
  why: string;
  source: string;
  tier: string;
  scene: string;
};

const LEADS: Lead[] = [
  {
    n: 1,
    city: "Kyiv",
    topic: "WAR",
    region: "Europe",
    headline: "Russia's overnight barrage kills 12+ across Ukraine",
    body: "123 drones + 25 cruise missiles; all cruise missiles downed. Kaniv dam hit; 13 regions affected.",
    why: "Moscow's biggest air attack in weeks hits power and dams as winter bites — and Kyiv renews its plea for Patriots.",
    source: "Reuters / ISW / Ukrenergo",
    tier: "CONFIRMED",
    scene: "barrage",
  },
  {
    n: 2,
    city: "Chagai",
    topic: "SIEGE",
    region: "South Asia",
    headline: "Reko Diq mine siege ends: 8 hostages executed",
    body: "BLA gunmen raided Barrick's copper-gold camp Friday night; siege ended Saturday, 7 gunmen killed.",
    why: "One of the world's largest copper-gold mines is shut after its deadliest attack — a blow to Pakistan.",
    source: "Reuters / AP / Barrick",
    tier: "CONFIRMED",
    scene: "mine",
  },
  {
    n: 3,
    city: "Gaza",
    topic: "CRISIS",
    region: "Middle East",
    headline: "Floods swamp 12 Gaza displacement camps",
    body: "Storm flooding swamped 12 camps, affecting 4,000+ people; 1.36m still live in tents. WHO warns of meningitis.",
    why: "Winter is now killing in the camps as surely as the war did — disease is spreading where shelter has failed.",
    source: "UN OCHA / WHO / Reuters",
    tier: "CONFIRMED",
    scene: "flood",
  },
  {
    n: 4,
    city: "Strait of Hormuz",
    topic: "ENERGY",
    region: "Middle East",
    headline: "Iran claims five tankers exploded in Hormuz",
    body: "IRGC Navy says five tankers exploded or caught fire in ship-to-ship transfers. AP could not verify the account.",
    why: "If true, the world's busiest oil artery is burning; if not, it is a claim designed to move oil prices and shipping.",
    source: "IRGC Navy via AP / Reuters",
    tier: "CLAIM",
    scene: "tanker",
  },
  {
    n: 5,
    city: "Farasan",
    topic: "WAR",
    region: "Middle East",
    headline: "Houthi missile hits Saudi port pier",
    body: "A Houthi ballistic missile struck the pier at Farasan Port off Jazan; limited damage, no injuries.",
    why: "The Houthis hit a Saudi port, a Riyadh-bound missile and a power station in 24 hours — the war is back on Saudi soil.",
    source: "Reuters / Saudi coalition",
    tier: "CONFIRMED",
    scene: "missile",
  },
  {
    n: 6,
    city: "Fort Hood",
    topic: "JUSTICE",
    region: "North America",
    headline: "First US military execution since 1961",
    body: "Nidal Hasan, 56, was executed by a 14-soldier firing squad, dead 1:17 p.m. local. Trump approved it in October.",
    why: "A 17-year case ends with a method the US military had not used in 65 years — and a president's signature on it.",
    source: "AP / Reuters / US Army",
    tier: "CONFIRMED",
    scene: "flag",
  },
  {
    n: 7,
    city: "Banjul",
    topic: "ELECTION",
    region: "Africa",
    headline: "Gambia votes — with marbles",
    body: "1,146,474 voters cast ballots at 1,773 stations; Barrow seeks a third term. Voters drop marbles into drums.",
    why: "West Africa's most unusual ballot is also a test of whether a third term can be won cleanly.",
    source: "Reuters / IEC Gambia",
    tier: "CONFIRMED",
    scene: "marbles",
  },
  {
    n: 8,
    city: "Global",
    topic: "MARKETS",
    region: "Global",
    headline: "Bitcoin crashes to $42,000 — lowest since January 2024",
    body: "Bitcoin plunged below $42,000 in a late-Friday flash crash (23:05 UTC) after a week that began near $60,000.",
    why: "A quarter of crypto's value vanished in a week — and the trigger was a government warning about quantum computing.",
    source: "Reuters / CoinDesk / CoinGlass",
    tier: "CONFIRMED",
    scene: "crash",
  },
  {
    n: 9,
    city: "Deep space",
    topic: "SCIENCE",
    region: "East Asia",
    headline: "China's Tianwen-2 samples an asteroid",
    body: "At 03:59 UTC, Tianwen-2 touched asteroid Kamo'oalewa from 30 m up and took its first samples — a first for China.",
    why: "A rock that may be a chip off the Moon is now on its way to Earth — China has joined the sample-return club.",
    source: "CNSA / Xinhua / SpaceNews",
    tier: "OFFICIAL",
    scene: "asteroid",
  },
  {
    n: 10,
    city: "Guanare",
    topic: "POLITICS",
    region: "Latin America",
    headline: "Stones thrown at Machado's convoy",
    body: "Stones, bottles and sticks were thrown at María Corina Machado's convoy in Guanare; no injuries.",
    why: "Venezuela's opposition leader was attacked in public for the first time since coming home — and she kept going.",
    source: "Reuters / SNTP",
    tier: "CONFIRMED",
    scene: "convoy",
  },
  {
    n: 11,
    city: "Beirut",
    topic: "POLITICS",
    region: "Middle East",
    headline: "Hezbollah vows indefinite campaign against the government",
    body: "Hezbollah chief Naim Qassem vowed sit-ins and protests 'indefinitely' — but no confrontation with the army.",
    why: "Lebanon's government and its most powerful armed group are now in open confrontation — with no end date.",
    source: "BBC / Al Jazeera / Reuters",
    tier: "CONFIRMED",
    scene: "protest",
  },
];

// ---------------------------------------------------------------------------
// Data: stories 12-34 (one line each)
// ---------------------------------------------------------------------------
type ListItem = { n: number; city: string; text: string; source: string; tier: string; region: string };

const LIST: ListItem[] = [
  { n: 12, city: "Doha", text: "Doha Forum opens: 6,750 attend, 126 nations", source: "QNA", tier: "CONFIRMED", region: "Middle East" },
  { n: 13, city: "Doha", text: "MI6 chief: 600,000+ Russian troops killed", source: "CNN", tier: "OFFICIAL", region: "Europe" },
  { n: 14, city: "London", text: "Chelsea 3–0 Liverpool: Caicedo, Emegha, Estêvão", source: "Reuters", tier: "CONFIRMED", region: "Europe" },
  { n: 15, city: "Abu Dhabi", text: "Hadjar takes maiden F1 pole, 1:23.956", source: "Formula1.com", tier: "CONFIRMED", region: "Global" },
  { n: 16, city: "Athens", text: "Greece tax portal offline ~3 hrs after cyber-attack", source: "BBC", tier: "REPORTED", region: "Europe" },
  { n: 17, city: "Rome", text: "Meloni promises €2.5bn energy relief", source: "LaPresse", tier: "CONFIRMED", region: "Europe" },
  { n: 18, city: "New Delhi", text: "SpiceJet grounds scheduled flights 5–10 Dec", source: "Reuters", tier: "CONFIRMED", region: "South Asia" },
  { n: 19, city: "New York", text: "Mangione asks for max 25 years; prosecutors seek life", source: "Reuters", tier: "CONFIRMED", region: "North America" },
  { n: 20, city: "Chicago", text: "'Chicago Med' star Marlyne Barrett dies at 48", source: "PEOPLE", tier: "CONFIRMED", region: "North America" },
  { n: 21, city: "La Paz", text: "Bolivia diesel strike, day six; talks fail", source: "Reuters", tier: "CONFIRMED", region: "Latin America" },
  { n: 22, city: "Kassanda", text: "Uganda bus–taxi crash kills 10", source: "Uganda police", tier: "CONFIRMED", region: "Africa" },
  { n: 23, city: "Kunar", text: "Rockfall kills 3 of a family in Kunar", source: "AIP", tier: "REPORTED", region: "South Asia" },
  { n: 24, city: "Nauru", text: "Nauru orders HIV tests for Fiji arrivals", source: "AFP", tier: "CONFIRMED", region: "Oceania" },
  { n: 25, city: "Tirupati", text: "Modi joins police chiefs' summit", source: "PMO", tier: "OFFICIAL", region: "South Asia" },
  { n: 26, city: "Sydney", text: "Sydney heat eases to ~29°C after 41.7°C peak", source: "BoM", tier: "CONFIRMED", region: "Oceania" },
  { n: 27, city: "NBA Cup", text: "Hawks, Spurs reach NBA Cup semis", source: "AP", tier: "CONFIRMED", region: "North America" },
  { n: 28, city: "Brasília", text: "Brazil court weighs Bolsonaro term cut", source: "Al Jazeera", tier: "CONFIRMED", region: "Latin America" },
  { n: 29, city: "World Chess", text: "Sindarov leads Gukesh 5.5–3.5 after Game 9 draw", source: "FIDE", tier: "CONFIRMED", region: "Europe" },
  { n: 30, city: "Zaporizhzhia", text: "Ninth ceasefire to repair nuclear plant power", source: "IAEA", tier: "CONFIRMED", region: "Europe" },
  { n: 31, city: "Jerusalem", text: "Eisenkot to declare government before deadline", source: "Reuters", tier: "REPORTED", region: "Middle East" },
  { n: 32, city: "Kabale", text: "Second Uganda crash kills 3", source: "Kabale police", tier: "REPORTED", region: "Africa" },
  { n: 33, city: "Kabul", text: "Afghanistan snow kills 61 in 3 days", source: "AFP", tier: "CONFIRMED", region: "South Asia" },
  { n: 34, city: "Bali", text: "New Asia Forum closes: $194bn pipeline", source: "Media OutReach", tier: "CONFIRMED", region: "Southeast Asia" },
];

// ---------------------------------------------------------------------------
// Data: big numbers, UTC strip, DATE CHECK, regions
// ---------------------------------------------------------------------------
const BIG_NUMBERS: { value: string; label: string; claim?: boolean }[] = [
  { value: "123", label: "Russian drones in overnight barrage" },
  { value: "$42,000", label: "Bitcoin's low, lowest since Jan 2024" },
  { value: "600,000", label: "Russian troops killed, per MI6 chief" },
  { value: "1,146,474", label: "registered voters in The Gambia" },
  { value: "6,750", label: "participants at the Doha Forum" },
  { value: "570", label: "meningitis cases in Gaza since mid-Oct" },
];

const UTC_EVENTS: { time: string; text: string }[] = [
  { time: "03:59", text: "Tianwen-2 samples asteroid" },
  { time: "06:50", text: "Uganda crash kills 10" },
  { time: "08:00", text: "Gambia polls open" },
  { time: "10:45", text: "Greece tax portal offline" },
  { time: "13:05", text: "Bitcoin $41,400, −13.8%" },
  { time: "17:00", text: "Meloni speaks at Atreju" },
  { time: "19:17", text: "Fort Hood execution" },
];

const DATE_CHECK_LEFT: string[] = [
  "Fri 4 Dec — IRGC claim: 3 tankers hit by mines",
  "Thu 3 + Fri 4 Dec — Houthi cruise missiles",
  "Fri 4 Dec — WHO meningitis warning, Gaza",
  "Fri night 4 Dec — Reko Diq raid began",
  "Thu/Fri — Greece cyber-attack detected",
  "Fri 4 Dec — Sydney 41.7°C, hottest Dec day",
  "Fri 4 Dec — KwaZulu-Natal gales",
  "Tue 1 Dec — Mauritania boat capsized",
  "Fri 4 Dec — Sindarov–Gukesh Game 9 played",
];

const DATE_CHECK_RIGHT: string[] = [
  "Fri evening 4 Dec — SpiceJet halt announced",
  "Tue 1 Dec — Nauru HIV-test order in force",
  "Fri 4 Dec 23:05 UTC — Bitcoin flash crash",
  "Thu 3 Dec — Thailand–Cambodia ceasefire",
  "Thu 3 Dec — Seoul martial-law anniversary",
  "Sep 2025 — Bolsonaro sentenced, 27 yrs",
  "Fri 28 Nov — Kunar school blast, 11 dead",
  "Sun 6 Dec — Gambia results; F1 race (not yet)",
];

const REGIONS: { name: string; count: number }[] = [
  { name: "Europe", count: 7 },
  { name: "Middle East", count: 6 },
  { name: "East Asia", count: 1 },
  { name: "Southeast Asia", count: 1 },
  { name: "South Asia", count: 5 },
  { name: "Africa", count: 3 },
  { name: "North America", count: 4 },
  { name: "Latin America", count: 3 },
  { name: "Oceania", count: 2 },
  { name: "Global", count: 2 },
];

// ---------------------------------------------------------------------------
// Vector scenes (54x54 boxes, drawn with primitives)
// ---------------------------------------------------------------------------
function drawScene(kind: string, x: number, y: number, s: number): void {
  // s = 54 box size; x,y = top-left
  const cx = x + s / 2;
  const cy = y + s / 2;
  // clip scene content to the box (scenes are drawn for 54px; smaller boxes crop)
  setClip(x, y, x + s, y + s);
  if (kind === "barrage") {
    rect(x, y, s, s, [31, 41, 55]);
    // buildings
    rect(x + 4, y + 26, 10, 28, [15, 23, 42]);
    rect(x + 16, y + 18, 12, 36, [30, 41, 59]);
    rect(x + 30, y + 30, 9, 24, [15, 23, 42]);
    rect(x + 41, y + 22, 9, 32, [30, 41, 59]);
    // windows
    for (const [wx, wy] of [[6, 30], [10, 36], [19, 22], [23, 30], [33, 34], [44, 26]]) {
      rect(x + wx, y + wy, 2, 2, [253, 224, 71]);
    }
    // explosions
    circle(x + 12, y + 12, 5, [249, 115, 22]);
    circle(x + 12, y + 12, 2, [253, 224, 71]);
    circle(x + 42, y + 10, 4, [239, 68, 68]);
    // missile trails
    line(x + 8, y + 4, x + 12, y + 12, [248, 250, 252]);
    line(x + 46, y + 2, x + 42, y + 10, [248, 250, 252]);
  } else if (kind === "mine") {
    rect(x, y, s, s, [214, 181, 128]);
    // headframe tower
    poly([x + 18, y + 50, x + 26, y + 8, x + 34, y + 50], [120, 85, 50]);
    line(x + 26, y + 8, x + 26, y + 50, [60, 42, 25]);
    line(x + 18, y + 50, x + 34, y + 50, [60, 42, 25]);
    // wheel
    ring(x + 26, y + 14, 5, [60, 42, 25]);
    // ground + fence
    rect(x, y + 48, s, 6, [146, 110, 62]);
    line(x + 4, y + 40, x + 50, y + 40, [90, 64, 38]);
    line(x + 8, y + 40, x + 8, y + 48, [90, 64, 38]);
    line(x + 46, y + 40, x + 46, y + 48, [90, 64, 38]);
  } else if (kind === "flood") {
    rect(x, y, s, s, [125, 160, 190]);
    // rain
    for (const [rx, ry] of [[6, 6], [16, 2], [26, 8], [36, 4], [46, 8], [12, 16], [32, 14], [44, 18]]) {
      line(x + rx, y + ry, x + rx - 2, y + ry + 6, [226, 232, 240]);
    }
    // tents
    poly([x + 6, y + 44, x + 16, y + 30, x + 26, y + 44], [245, 245, 244]);
    poly([x + 28, y + 44, x + 38, y + 30, x + 48, y + 44], [226, 232, 240]);
    // water waves
    for (const wy of [46, 50]) {
      for (let wx = 2; wx < s - 4; wx += 8) {
        line(x + wx, y + wy, x + wx + 4, y + wy - 2, [59, 130, 246]);
      }
    }
  } else if (kind === "tanker") {
    rect(x, y, s, s, [186, 130, 80]);
    // sea
    rect(x, y + 34, s, 20, [37, 99, 235]);
    // hull
    poly([x + 4, y + 30, x + 50, y + 30, x + 46, y + 40, x + 8, y + 40], [127, 29, 29]);
    // containers
    rect(x + 12, y + 20, 8, 10, [234, 88, 12]);
    rect(x + 22, y + 20, 8, 10, [22, 163, 74]);
    rect(x + 32, y + 20, 8, 10, [234, 179, 8]);
    // bridge
    rect(x + 42, y + 16, 6, 14, [245, 245, 244]);
    // fire + smoke
    circle(x + 26, y + 14, 5, [249, 115, 22]);
    circle(x + 26, y + 14, 2, [253, 224, 71]);
    circle(x + 20, y + 6, 3, [100, 116, 139]);
    circle(x + 30, y + 4, 4, [100, 116, 139]);
  } else if (kind === "missile") {
    rect(x, y, s, s, [15, 23, 42]);
    // stars
    for (const [sx, sy] of [[6, 6], [20, 4], [38, 8], [48, 5], [12, 16], [44, 16]]) {
      setPx(x + sx, y + sy, [255, 255, 255]);
    }
    // missile arc
    line(x + 8, y + 46, x + 20, y + 30, [248, 250, 252]);
    line(x + 20, y + 30, x + 34, y + 16, [248, 250, 252]);
    circle(x + 36, y + 13, 4, [249, 115, 22]);
    circle(x + 36, y + 13, 2, [253, 224, 71]);
    // pier
    rect(x + 4, y + 48, 46, 3, [120, 113, 108]);
    for (const px of [10, 24, 38]) line(x + px, y + 48, x + px, y + 54, [87, 83, 78]);
    // sea
    rect(x, y + 51, s, 3, [29, 78, 216]);
  } else if (kind === "flag") {
    // US flag
    for (let i = 0; i < 7; i++) {
      rect(x, y + i * 8, s, 4, i % 2 === 0 ? [185, 28, 28] : [255, 255, 255]);
    }
    rect(x, y, 24, 28, [29, 78, 216]);
    for (const [sx, sy] of [[4, 4], [12, 4], [20, 4], [8, 12], [16, 12], [4, 20], [12, 20], [20, 20]]) {
      circle(x + sx, y + sy, 1, [255, 255, 255]);
    }
    // gavel bar
    rect(x, y + 50, s, 4, [120, 85, 50]);
  } else if (kind === "marbles") {
    rect(x, y, s, s, [232, 213, 183]);
    // drums
    rect(x + 5, y + 18, 12, 30, [220, 38, 38]);
    rect(x + 21, y + 18, 12, 30, [37, 99, 235]);
    rect(x + 37, y + 18, 12, 30, [22, 163, 74]);
    ellipse(x + 11, y + 18, 6, 3, [127, 29, 29]);
    ellipse(x + 27, y + 18, 6, 3, [30, 64, 175]);
    ellipse(x + 43, y + 18, 6, 3, [20, 83, 45]);
    // marbles
    circle(x + 11, y + 10, 3, [220, 38, 38]);
    circle(x + 27, y + 7, 3, [37, 99, 235]);
    circle(x + 43, y + 11, 3, [22, 163, 74]);
    circle(x + 19, y + 12, 3, [234, 179, 8]);
  } else if (kind === "crash") {
    rect(x, y, s, s, [254, 242, 242]);
    // axes
    line(x + 8, y + 46, x + 8, y + 8, [100, 116, 139]);
    line(x + 8, y + 46, x + 50, y + 46, [100, 116, 139]);
    // falling chart line
    line(x + 10, y + 14, x + 20, y + 20, [220, 38, 38]);
    line(x + 20, y + 20, x + 28, y + 18, [220, 38, 38]);
    line(x + 28, y + 18, x + 38, y + 32, [220, 38, 38]);
    line(x + 38, y + 32, x + 48, y + 42, [220, 38, 38]);
    // arrow head
    poly([x + 44, y + 38, x + 50, y + 44, x + 42, y + 46], [220, 38, 38]);
    // candlesticks
    rect(x + 14, y + 30, 4, 10, [34, 197, 94]);
    rect(x + 30, y + 34, 4, 8, [220, 38, 38]);
  } else if (kind === "asteroid") {
    rect(x, y, s, s, [2, 6, 23]);
    // stars
    for (const [sx, sy] of [[5, 5], [15, 9], [28, 4], [40, 10], [48, 6], [9, 20], [45, 24], [35, 40]]) {
      setPx(x + sx, y + sy, [255, 255, 255]);
    }
    // asteroid
    poly([x + 18, y + 22, x + 28, y + 16, x + 38, y + 20, x + 42, y + 30, x + 36, y + 40, x + 24, y + 42, x + 16, y + 34], [148, 163, 184]);
    circle(x + 26, y + 28, 3, [100, 116, 139]);
    circle(x + 34, y + 34, 2, [100, 116, 139]);
    // spacecraft
    rect(x + 40, y + 44, 10, 5, [226, 232, 240]);
    line(x + 40, y + 46, x + 34, y + 46, [148, 163, 184]);
    line(x + 50, y + 46, x + 54, y + 46, [148, 163, 184]);
  } else if (kind === "convoy") {
    rect(x, y, s, s, [226, 213, 183]);
    // road
    rect(x, y + 34, s, 14, [87, 83, 78]);
    for (let dx = 2; dx < s; dx += 10) rect(x + dx, y + 40, 5, 2, [255, 255, 255]);
    // car
    rect(x + 12, y + 22, 30, 12, [29, 78, 216]);
    poly([x + 18, y + 22, x + 22, y + 14, x + 32, y + 14, x + 36, y + 22], [29, 78, 216]);
    circle(x + 18, y + 36, 4, [26, 26, 26]);
    circle(x + 36, y + 36, 4, [26, 26, 26]);
    // stones flying
    circle(x + 46, y + 10, 3, [120, 113, 108]);
    circle(x + 40, y + 6, 2, [120, 113, 108]);
    circle(x + 50, y + 18, 2, [120, 113, 108]);
  } else if (kind === "protest") {
    rect(x, y, s, s, [254, 242, 242]);
    // buildings
    rect(x + 4, y + 20, 10, 34, [100, 116, 139]);
    rect(x + 40, y + 16, 10, 38, [100, 116, 139]);
    // crowd heads
    for (const [hx, hy] of [[12, 40], [22, 44], [32, 40], [42, 44]]) {
      circle(x + hx, y + hy, 4, [180, 83, 9]);
      rect(x + hx - 4, y + hy + 4, 8, 6, [37, 99, 235]);
    }
    // banner
    rect(x + 10, y + 28, 34, 6, [185, 28, 28]);
    // flag pole
    line(x + 26, y + 28, x + 26, y + 12, [60, 42, 25]);
    poly([x + 26, y + 12, x + 38, y + 15, x + 26, y + 18], [220, 38, 38]);
  } else {
    rect(x, y, s, s, [226, 232, 240]);
    circle(cx, cy, 12, [100, 116, 139]);
  }
  // thin frame around the scene
  clearClip();
  rect(x, y, s, 1, LINE);
  rect(x, y + s - 1, s, 1, LINE);
  rect(x, y, 1, s, LINE);
  rect(x + s - 1, y, 1, s, LINE);
}

// ---------------------------------------------------------------------------
// World map (simplified equirectangular polygons, lon/lat)
// ---------------------------------------------------------------------------
const CONTINENTS: number[][][] = [
  // North America
  [[-168,66],[-160,70],[-140,70],[-130,71],[-120,70],[-110,68],[-100,69],[-90,68],[-85,66],[-82,62],[-78,62],[-76,58],[-70,58],[-65,60],[-60,55],[-55,52],[-60,47],[-65,44],[-70,42],[-75,38],[-76,35],[-80,32],[-81,26],[-84,30],[-88,29],[-90,21],[-94,18],[-97,16],[-92,14],[-88,13],[-83,9],[-80,8],[-77,7],[-79,9],[-83,10],[-87,13],[-90,14],[-95,16],[-97,16],[-100,20],[-105,20],[-110,23],[-114,28],[-117,32],[-122,37],[-124,42],[-124,48],[-128,50],[-132,55],[-135,58],[-140,60],[-150,60],[-155,58],[-162,55],[-165,60],[-168,66]],
  // Greenland
  [[-58,64],[-52,60],[-43,60],[-40,64],[-32,68],[-25,70],[-20,70],[-25,74],[-35,76],[-50,76],[-58,74],[-58,70]],
  // South America
  [[-77,7],[-80,4],[-80,-3],[-81,-6],[-78,-12],[-72,-18],[-70,-25],[-70,-35],[-72,-45],[-70,-52],[-66,-55],[-68,-50],[-65,-45],[-62,-40],[-58,-34],[-52,-32],[-48,-28],[-41,-23],[-39,-17],[-35,-9],[-35,-6],[-40,-3],[-44,-2],[-50,0],[-53,4],[-58,6],[-62,9],[-68,11],[-72,12],[-76,10],[-77,7]],
  // Africa
  [[-17,15],[-17,21],[-11,27],[-10,31],[-6,35],[0,36],[10,37],[11,34],[19,32],[25,32],[30,31],[32,31],[34,28],[36,24],[38,20],[39,15],[43,12],[48,11],[51,12],[46,8],[42,2],[41,-2],[40,-8],[40,-12],[37,-17],[35,-22],[32,-26],[28,-33],[22,-35],[18,-32],[16,-28],[14,-22],[12,-18],[13,-12],[12,-6],[9,-1],[9,4],[-8,4],[-13,8],[-17,12]],
  // Eurasia
  [[-10,36],[-9,43],[-5,44],[-2,48],[-4,49],[-1,51],[2,51],[4,53],[8,55],[8,57],[10,59],[6,60],[5,62],[10,64],[14,67],[18,69],[22,70],[28,71],[32,70],[38,68],[44,68],[50,69],[56,69],[62,70],[68,72],[75,73],[82,73],[90,75],[98,76],[105,77],[112,76],[118,73],[125,72],[132,72],[140,72],[148,71],[155,70],[162,69],[170,67],[178,65],[178,62],[170,60],[162,58],[158,52],[155,59],[150,59],[143,55],[141,50],[139,45],[135,43],[130,42],[127,40],[124,38],[121,34],[120,30],[122,27],[118,24],[112,22],[108,18],[106,10],[104,8],[101,7],[98,10],[95,15],[93,20],[91,22],[88,22],[86,20],[83,18],[80,15],[80,10],[77,8],[75,11],[73,18],[71,21],[69,22],[66,25],[62,25],[58,26],[56,27],[54,26],[52,25],[50,28],[48,30],[49,27],[51,25],[54,24],[57,25],[59,22],[57,19],[55,17],[52,15],[48,14],[44,13],[43,12],[40,15],[39,21],[37,25],[35,28],[34,31],[33,31],[30,36],[27,37],[23,36],[20,40],[19,42],[15,44],[13,45],[8,44],[3,42],[0,40],[-2,37],[-6,36],[-9,37]],
  // Australia
  [[113,-22],[114,-28],[115,-32],[118,-35],[123,-34],[129,-32],[132,-32],[135,-35],[138,-35],[140,-38],[145,-38],[150,-37],[153,-32],[153,-27],[150,-23],[146,-19],[142,-15],[142,-11],[137,-12],[135,-15],[132,-12],[130,-13],[126,-14],[122,-17],[118,-20]],
  // UK
  [[-5,50],[-3,53],[-5,56],[-4,58],[-2,57],[0,53],[1,51],[-2,50]],
  // Japan
  [[130,31],[132,33],[135,34],[137,35],[139,37],[140,39],[141,41],[141,44],[143,42],[141,38],[138,36],[135,34],[132,32]],
  // Indonesia
  [[95,5],[98,3],[100,0],[103,-3],[106,-6],[110,-7],[114,-8],[118,-9],[122,-9],[125,-9],[128,-8],[131,-4],[131,-1],[128,1],[125,1],[122,0],[119,0],[116,0],[112,3],[108,2],[105,3],[102,4],[98,5]],
  // New Zealand
  [[167,-45],[169,-43],[172,-41],[174,-39],[176,-38],[178,-38],[176,-40],[174,-42],[171,-44],[168,-46]],
  // Madagascar
  [[44,-16],[47,-15],[50,-16],[50,-20],[47,-24],[45,-25],[44,-20]],
  // Iceland
  [[-22,64],[-18,63],[-14,64],[-15,66],[-20,66],[-24,65]],
  // Cuba
  [[-84,22],[-80,23],[-76,21],[-74,20],[-78,21],[-82,22]],
];

const PINS: { n: number; lat: number; lon: number }[] = [
  { n: 1, lat: 50.45, lon: 30.52 }, // Kyiv
  { n: 2, lat: 29.0, lon: 62.5 }, // Reko Diq
  { n: 3, lat: 31.5, lon: 34.47 }, // Gaza
  { n: 4, lat: 26.6, lon: 56.3 }, // Hormuz
  { n: 5, lat: 16.7, lon: 42.1 }, // Farasan
  { n: 6, lat: 31.13, lon: -97.78 }, // Fort Hood
  { n: 7, lat: 13.45, lon: -16.58 }, // Banjul
  { n: 8, lat: 51.5, lon: -0.12 }, // London (Global pin)
  { n: 9, lat: 27.9, lon: 102.3 }, // Xichang (Tianwen-2)
  { n: 10, lat: 9.0, lon: -69.75 }, // Guanare
  { n: 11, lat: 33.89, lon: 35.5 }, // Beirut
];

// ---------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------
let F_SANS: Font;
let F_SANS_B: Font;
let F_SERIF_B: Font;
let F_SERIF_BI: Font;

function tagChip(text: string, x: number, y: number, size: number): number {
  // draws a filled tag chip at (x,y) top-left; returns its width
  const c = TIER_COLORS[text] ?? [100, 116, 139];
  const w = textWidth(F_SANS_B, size, text) + 10;
  const h = size + 5;
  rect(x, y, w, h, c);
  drawText(F_SANS_B, size, text, x + 5, y + size + 1, [255, 255, 255]);
  return w;
}

function drawLeadCard(lead: Lead, x: number, y: number, w: number, h: number): void {
  rect(x, y, w, h, CARD);
  // border
  rect(x, y, w, 1, LINE);
  rect(x, y + h - 1, w, 1, LINE);
  rect(x, y, 1, h, LINE);
  rect(x + w - 1, y, 1, h, LINE);
  const rc = REGION_COLORS[lead.region] ?? [100, 116, 139];
  // number badge
  circle(x + 17, y + 12, 9, RED);
  drawTextCentered(F_SANS_B, 11, String(lead.n), x + 17, y + 16, [255, 255, 255]);
  // kicker
  drawText(F_SANS_B, 10, lead.city.toUpperCase() + " · " + lead.topic, x + 30, y + 16, rc);
  // tier tag, top-right (keeps the bottom row clear for body / why / source)
  const tagW = textWidth(F_SANS_B, 8.5, lead.tier) + 10;
  tagChip(lead.tier, x + w - 8 - tagW, y + 5, 8.5);
  // scene (50px, clipped to its frame; content drawn for 54px crops cleanly)
  drawScene(lead.scene, x + 8, y + 22, 50);
  // headline (right of scene, max 2 lines, shrink if needed)
  const head = fitText(F_SANS_B, 14, 12, lead.headline, w - 76, 2);
  let hy = y + 36;
  for (const ln of head.lines) {
    drawText(F_SANS_B, head.size, ln, x + 66, hy, INK);
    hy += head.size + 2;
  }
  // body (full width, max 2 lines)
  const body = fitText(F_SANS, 10.5, 9.5, lead.body, w - 16, 2);
  let by = y + 82;
  for (const ln of body.lines) {
    drawText(F_SANS, body.size, ln, x + 8, by, [45, 45, 45]);
    by += body.size + 2;
  }
  // WHY IT MATTERS (max 2 lines, italic)
  const whyText = "Why: " + lead.why;
  const why = fitText(F_SANS, 9.5, 8.5, whyText, w - 16, 2);
  let wy = y + 104;
  for (const ln of why.lines) {
    drawText(F_SANS, why.size, ln, x + 8, wy, [60, 58, 52]);
    wy += why.size + 2;
  }
  // source line at the bottom (full width now that the tag moved up)
  drawText(F_SANS, 8.5, lead.source, x + 8, y + h - 4, MUTED);
}

function drawHowSure(x: number, y: number, w: number, h: number): void {
  rect(x, y, w, h, CARD);
  rect(x, y, w, 1, LINE);
  rect(x, y + h - 1, w, 1, LINE);
  rect(x, y, 1, h, LINE);
  rect(x + w - 1, y, 1, h, LINE);
  drawText(F_SANS_B, 12, "HOW SURE", x + 10, y + 18, INK);
  const rows: [string, string][] = [
    ["CONFIRMED", "= 2+ outlets"],
    ["OFFICIAL", "= on record"],
    ["REPORTED", "= one wire"],
    ["CLAIM", "= one party's claim"],
  ];
  let ry = y + 40;
  for (const [tag, desc] of rows) {
    tagChip(tag, x + 10, ry - 10, 9);
    drawText(F_SANS, 10, desc, x + 10 + textWidth(F_SANS_B, 9, tag) + 18, ry + 1, INK);
    ry += 22;
  }
}

function drawMap(x: number, y: number, w: number, h: number): void {
  rect(x, y, w, h, MAP_OCEAN);
  const lonScale = w / 360;
  const latScale = lonScale * 0.5;
  const topLat = 85;
  const px = (lon: number): number => x + (lon + 170) * lonScale;
  const py = (lat: number): number => y + (topLat - lat) * latScale;
  for (const cont of CONTINENTS) {
    const pts: number[] = [];
    for (const [lon, lat] of cont) {
      pts.push(px(lon), py(lat));
    }
    poly(pts, MAP_LAND);
  }
  // pins with repulsion so close pins (Gaza/Beirut, Hormuz/Reko Diq) separate
  const pos = PINS.map((p) => ({ n: p.n, x: px(p.lon), y: py(p.lat) }));
  for (let iter = 0; iter < 3; iter++) {
    for (let i = 0; i < pos.length; i++) {
      for (let j = i + 1; j < pos.length; j++) {
        const dx = pos[j].x - pos[i].x;
        const dy = pos[j].y - pos[i].y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < 21 && d > 0.01) {
          const push = Math.min(10, (21 - d) / 2);
          const ux = dx / d;
          const uy = dy / d;
          pos[i].x -= ux * push;
          pos[i].y -= uy * push;
          pos[j].x += ux * push;
          pos[j].y += uy * push;
        }
      }
    }
  }
  for (const p of pos) {
    circle(p.x, p.y, 9, RED);
    ring(p.x, p.y, 9, [255, 255, 255]);
    drawTextCentered(F_SANS_B, 10, String(p.n), p.x, p.y + 4, [255, 255, 255]);
  }
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------
function render(): void {
  fillAll(PAPER);
  const M = 14; // margin

  // ---- Masthead ----
  drawTextCentered(F_SERIF_B, 38, "THE WORLD IN ONE DAY", W / 2, 44, INK, 1);
  drawTextCentered(F_SERIF_B, 23, "Saturday 5 December 2026", W / 2, 72, INK);
  drawTextCentered(
    F_SANS_B,
    11,
    "34 STORIES · 10 REGIONS · ONE PAGE · COMPILED AFTER THE UTC DAY ENDED",
    W / 2,
    90,
    DARKRED,
    1,
  );
  drawTextCentered(
    F_SERIF_BI,
    13,
    "Russia's barrage kills 12+ in Ukraine · Bitcoin crashes to $42,000 · Reko Diq siege ends with 8 hostages executed",
    W / 2,
    110,
    RED,
  );

  // ---- Big numbers strip ----
  hline(M, W - M, 118, LINE);
  const colW = (W - 2 * M) / 6;
  BIG_NUMBERS.forEach((bn, i) => {
    const cx = M + colW * i + colW / 2;
    drawTextCentered(F_SERIF_B, 24, bn.value, cx, 142, RED);
    const lab = wrapText(F_SANS, 9.5, bn.label, colW - 10);
    let ly = 155;
    for (const ln of lab.slice(0, 2)) {
      drawTextCentered(F_SANS, 9.5, ln, cx, ly, INK);
      ly += 11;
    }
    if (i < 5) vline(M + colW * (i + 1), 122, 164, LINE);
  });
  hline(M, W - M, 168, LINE);

  // ---- DAY IN UTC strip ----
  drawText(F_SANS_B, 10, "DAY IN UTC", M, 182, INK);
  const utcLine1 =
    "03:59 Tianwen-2 samples asteroid  ·  06:50 Uganda crash kills 10  ·  08:00 Gambia polls open  ·  10:45 Greece tax portal offline";
  const utcLine2 =
    "13:05 Bitcoin $41,400, −13.8%  ·  17:00 Meloni speaks at Atreju  ·  19:17 Fort Hood execution";
  drawTextCentered(F_SANS, 10, utcLine1, W / 2 + 30, 182, INK);
  drawTextCentered(F_SANS, 10, utcLine2, W / 2 + 30, 194, INK);

  // ---- Region chips ----
  {
    let total = 0;
    const parts: { w: number; name: string; count: number }[] = [];
    for (const r of REGIONS) {
      const label = r.name.toUpperCase() + " " + r.count;
      const w = 10 + textWidth(F_SANS_B, 10, label) + 8;
      parts.push({ w, name: r.name, count: r.count });
      total += w;
    }
    let cx = (W - total) / 2;
    for (const p of parts) {
      circle(cx + 5, 208, 4, REGION_COLORS[p.name]);
      drawText(F_SANS_B, 10, p.name.toUpperCase() + " " + p.count, cx + 12, 212, INK);
      cx += p.w;
    }
  }

  // ---- Lead cards: 3 cols x 4 rows ----
  const cardW = 326;
  const cardH = 128;
  const gap = 6;
  const x0 = M;
  const y0 = 222;
  for (let i = 0; i < 11; i++) {
    const col = i % 3;
    const row = Math.floor(i / 3);
    drawLeadCard(LEADS[i], x0 + col * (cardW + gap), y0 + row * (cardH + gap), cardW, cardH);
  }
  // 12th slot: HOW SURE legend
  drawHowSure(x0 + 2 * (cardW + gap), y0 + 3 * (cardH + gap), cardW, cardH);

  // ---- Bottom: MORE NEWS list (left) + map + DATE CHECK (right) ----
  const botY = 758;
  drawText(F_SANS_B, 12, "MORE NEWS 12–34", M, botY + 12, INK);
  hline(M, 496, botY + 17, LINE);
  {
    let ly = botY + 30;
    for (const item of LIST) {
      const rc = REGION_COLORS[item.region] ?? [100, 116, 139];
      drawText(F_SANS_B, 9.5, item.n + ".", M, ly, INK);
      drawText(F_SANS_B, 9.5, item.city.toUpperCase() + " —", M + 22, ly, rc);
      const cityW = textWidth(F_SANS_B, 9.5, item.city.toUpperCase() + " —");
      const suffix = " (" + item.source + ")";
      const tagW = textWidth(F_SANS_B, 8, item.tier) + 8;
      // shrink the story text only; the "(source)" suffix is never truncated
      let tsize = 9.5;
      let ttext = item.text;
      const avail = 496 - (M + 22 + cityW + 6) - tagW - 8;
      while (tsize > 8.5 && textWidth(F_SANS, tsize, ttext + suffix) > avail) tsize -= 0.5;
      while (
        textWidth(F_SANS, tsize, ttext + suffix) > avail &&
        ttext.length > 4
      ) {
        ttext = ttext.slice(0, -1);
      }
      if (ttext !== item.text) ttext = ttext.replace(/[,;:\s]*$/, "") + "…";
      drawText(F_SANS, tsize, ttext + suffix, M + 22 + cityW + 6, ly, INK);
      tagChip(item.tier, 496 - tagW, ly - 9, 8);
      ly += 10;
    }
  }

  // Map (right)
  drawText(F_SANS_B, 11, "WHERE IT HAPPENED — PICTURES DRAWN IN CODE, NOT PHOTOS", 508, botY + 12, INK);
  drawMap(508, botY + 18, 502, 124);
  // DATE CHECK
  const dcY = botY + 156;
  drawText(F_SANS_B, 11, "DATE CHECK — NOT 5 DECEMBER", 508, dcY, RED);
  hline(508, W - M, dcY + 4, LINE);
  {
    let ly = dcY + 16;
    for (let i = 0; i < 9; i++) {
      if (i < DATE_CHECK_LEFT.length) {
        drawText(F_SANS, 9, "• " + DATE_CHECK_LEFT[i], 508, ly, INK);
      }
      if (i < DATE_CHECK_RIGHT.length) {
        drawText(F_SANS, 9, "• " + DATE_CHECK_RIGHT[i], 762, ly, INK);
      }
      ly += 9.5;
    }
  }

  // ---- Footer ----
  drawTextCentered(
    F_SANS,
    9,
    "Compiled after 5 December ended in UTC · Pictures drawn in code, not photos",
    W / 2,
    1018,
    MUTED,
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function loadFont(file: string, name: string): Font {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const buf = fs.readFileSync(path.join(dir, file));
  return new Font(buf, name);
}

function main(): void {
  F_SANS = loadFont("DejaVuSans.ttf", "sans");
  F_SANS_B = loadFont("DejaVuSans-Bold.ttf", "sans-bold");
  F_SERIF_B = loadFont("DejaVuSerif-Bold.ttf", "serif-bold");
  F_SERIF_BI = loadFont("LiberationSerif-BoldItalic.ttf", "serif-bolditalic");
  render();
  const png = encodePNG();
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "out";
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "entry.png");
  fs.writeFileSync(outPath, png);
  console.log("wrote " + outPath + " " + png.length + " bytes, " + W + "x" + H);
}

main();
