/**
 * 极简 PNG 解码器：仅支持 8-bit RGBA、非隔行（color type 6 / bit depth 8 / interlace 0），
 * 用于在浏览器 Worker 与 Node 测试中解码贴图图集 `block-atlas.png`。
 *
 * 不依赖 Canvas / DOM，解压使用已有依赖 fflate（`unzlibSync`）。
 */

import { unzlibSync } from 'fflate';

export interface DecodedPng {
  width: number;
  height: number;
  /** RGBA 连续像素，长度 = width × height × 4 */
  data: Uint8Array;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readChunkType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) {
    return a;
  }
  return pb <= pc ? b : c;
}

/** 解码 PNG 为 RGBA 像素数据。 */
export function decodePng(input: Uint8Array): DecodedPng {
  if (input.length < 33 || PNG_SIGNATURE.some((value, index) => input[index] !== value)) {
    throw new Error('不是有效的 PNG 文件');
  }
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat: Uint8Array[] = [];

  while (offset + 8 <= input.length) {
    const length = view.getUint32(offset);
    const type = readChunkType(input, offset + 4);
    const dataStart = offset + 8;
    if (dataStart + length + 4 > input.length) {
      throw new Error(`PNG 数据块 ${type} 越界`);
    }
    if (type === 'IHDR') {
      if (length < 13) {
        throw new Error('PNG IHDR 数据块过短');
      }
      width = view.getUint32(dataStart);
      height = view.getUint32(dataStart + 4);
      bitDepth = input[dataStart + 8];
      colorType = input[dataStart + 9];
      interlace = input[dataStart + 12];
    } else if (type === 'IDAT') {
      idat.push(input.subarray(dataStart, dataStart + length));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataStart + length + 4;
  }

  if (width <= 0 || height <= 0) {
    throw new Error('PNG 缺少有效的 IHDR');
  }
  if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
    throw new Error(
      `仅支持 8-bit RGBA 非隔行 PNG（当前 bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}）`,
    );
  }
  if (idat.length === 0) {
    throw new Error('PNG 缺少 IDAT 数据块');
  }

  const total = idat.reduce((sum, chunk) => sum + chunk.length, 0);
  const compressed = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of idat) {
    compressed.set(chunk, cursor);
    cursor += chunk.length;
  }

  let raw: Uint8Array;
  try {
    raw = unzlibSync(compressed);
  } catch (error) {
    throw new Error(`PNG 解压失败：${error instanceof Error ? error.message : String(error)}`);
  }

  const bpp = 4;
  const stride = width * bpp;
  const rowBytes = stride + 1;
  if (raw.length < rowBytes * height) {
    throw new Error('PNG 像素数据长度不足');
  }

  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * rowBytes];
    const src = y * rowBytes + 1;
    const dst = y * stride;
    const prev = dst - stride;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[src + x];
      const left = x >= bpp ? out[dst + x - bpp] : 0;
      const up = y > 0 ? out[prev + x] : 0;
      const upLeft = y > 0 && x >= bpp ? out[prev + x - bpp] : 0;
      let result: number;
      switch (filter) {
        case 0:
          result = value;
          break;
        case 1:
          result = value + left;
          break;
        case 2:
          result = value + up;
          break;
        case 3:
          result = value + ((left + up) >> 1);
          break;
        case 4:
          result = value + paeth(left, up, upLeft);
          break;
        default:
          throw new Error(`不支持的 PNG 行滤波器类型: ${filter}`);
      }
      out[dst + x] = result & 0xff;
    }
  }
  return { width, height, data: out };
}
