/**
 * NBT 读写（大端 / 小端）与 gzip 封装。
 *
 * 移植自 Python 端 `giant_block/bedrock/nbt.py`（小端序列化）以及 nbtlib 的通用
 * NBT 解析。要点：
 * - 字符串编码为 ``[u16 长度][utf-8 字节]``，长度字节序随 NBT 字节序；
 * - List 为 ``[元素 tag id u8][长度 i32][元素 payload...]``，空列表写 ``[TAG_End, 0]``；
 * - Compound 为若干 ``[tag id u8][名字][payload]`` + 结尾 ``TAG_End``；
 * - 基岩版小端 NBT（.mcstructure、level.dat）与 Java 大端 NBT（.nbt，gzip）共用本模块。
 */

import { gunzipSync, gzipSync } from 'fflate';

/** NBT 标签类型 id（标准 NBT）。 */
export const TAG_END = 0;
export const TAG_BYTE = 1;
export const TAG_SHORT = 2;
export const TAG_INT = 3;
export const TAG_LONG = 4;
export const TAG_FLOAT = 5;
export const TAG_DOUBLE = 6;
export const TAG_BYTE_ARRAY = 7;
export const TAG_STRING = 8;
export const TAG_LIST = 9;
export const TAG_COMPOUND = 10;
export const TAG_INT_ARRAY = 11;
export const TAG_LONG_ARRAY = 12;

export type TagType =
  | typeof TAG_END
  | typeof TAG_BYTE
  | typeof TAG_SHORT
  | typeof TAG_INT
  | typeof TAG_LONG
  | typeof TAG_FLOAT
  | typeof TAG_DOUBLE
  | typeof TAG_BYTE_ARRAY
  | typeof TAG_STRING
  | typeof TAG_LIST
  | typeof TAG_COMPOUND
  | typeof TAG_INT_ARRAY
  | typeof TAG_LONG_ARRAY;

/** 带类型的 NBT 标签。value 的具体形态取决于 type。 */
export interface NbtTag {
  type: TagType;
  value: unknown;
}

/** Compound：键按插入顺序保存（JS 普通对象对非整数键保序）。 */
export type NbtCompound = Record<string, NbtTag>;

/** NBT 转成的普通 JS 值（用于 blockstate 状态等）。 */
export type NbtPlain = string | number | boolean | NbtPlain[] | { [key: string]: NbtPlain };

// ---------------------------------------------------------------------------
// 构造辅助
// ---------------------------------------------------------------------------

export function tagByte(value: number): NbtTag {
  return { type: TAG_BYTE, value };
}

export function tagShort(value: number): NbtTag {
  return { type: TAG_SHORT, value };
}

export function tagInt(value: number): NbtTag {
  return { type: TAG_INT, value };
}

export function tagLong(value: number | bigint): NbtTag {
  return { type: TAG_LONG, value: typeof value === 'bigint' ? value : BigInt(Math.trunc(value)) };
}

export function tagFloat(value: number): NbtTag {
  return { type: TAG_FLOAT, value };
}

export function tagDouble(value: number): NbtTag {
  return { type: TAG_DOUBLE, value };
}

export function tagString(value: string): NbtTag {
  return { type: TAG_STRING, value };
}

export function tagCompound(entries: NbtCompound = {}): NbtTag {
  return { type: TAG_COMPOUND, value: entries };
}

export function tagList(elementType: TagType, items: NbtTag[]): NbtTag {
  return { type: TAG_LIST, value: { elementType, items } };
}

export function tagIntList(values: Iterable<number>): NbtTag {
  const items: NbtTag[] = [];
  for (const value of values) {
    items.push({ type: TAG_INT, value });
  }
  return tagList(TAG_INT, items);
}

// ---------------------------------------------------------------------------
// 读取辅助（类型校验）
// ---------------------------------------------------------------------------

export function expectTag(tag: NbtTag | undefined, type: TagType, label: string): NbtTag {
  if (tag === undefined || tag.type !== type) {
    throw new Error(`NBT 字段 ${label} 缺失或类型不符`);
  }
  return tag;
}

export function asNumber(tag: NbtTag | undefined, label = '字段'): number {
  if (tag === undefined) {
    throw new Error(`NBT ${label} 缺失`);
  }
  if (
    tag.type >= TAG_BYTE &&
    tag.type <= TAG_DOUBLE
  ) {
    return typeof tag.value === 'bigint' ? Number(tag.value) : Number(tag.value);
  }
  throw new Error(`NBT ${label} 不是数值标签`);
}

export function asString(tag: NbtTag | undefined, label = '字段'): string {
  if (tag === undefined || tag.type !== TAG_STRING) {
    throw new Error(`NBT ${label} 缺失或不是字符串`);
  }
  return String(tag.value);
}

export function asCompound(tag: NbtTag | undefined, label = '字段'): NbtCompound {
  if (tag === undefined || tag.type !== TAG_COMPOUND) {
    throw new Error(`NBT ${label} 缺失或不是 Compound`);
  }
  return tag.value as NbtCompound;
}

export function asListItems(tag: NbtTag | undefined, label = '字段'): NbtTag[] {
  if (tag === undefined || tag.type !== TAG_LIST) {
    throw new Error(`NBT ${label} 缺失或不是 List`);
  }
  return (tag.value as { elementType: TagType; items: NbtTag[] }).items;
}

/** 把 NBT 标签递归转成普通 JS 值（对应 Python `_nbt_value_to_python`）。 */
export function plainValue(tag: NbtTag | undefined): NbtPlain | undefined {
  if (tag === undefined) {
    return undefined;
  }
  switch (tag.type) {
    case TAG_BYTE:
    case TAG_SHORT:
    case TAG_INT:
    case TAG_FLOAT:
    case TAG_DOUBLE:
      return Number(tag.value);
    case TAG_LONG:
      return Number(tag.value as bigint);
    case TAG_STRING:
      return String(tag.value);
    case TAG_LIST: {
      const items = (tag.value as { items: NbtTag[] }).items;
      return items.map((item) => plainValue(item) as NbtPlain);
    }
    case TAG_COMPOUND: {
      const entries = tag.value as NbtCompound;
      const out: { [key: string]: NbtPlain } = {};
      for (const [key, value] of Object.entries(entries)) {
        out[key] = plainValue(value) as NbtPlain;
      }
      return out;
    }
    case TAG_BYTE_ARRAY:
      return Array.from(tag.value as Int8Array);
    case TAG_INT_ARRAY:
      return Array.from(tag.value as Int32Array);
    case TAG_LONG_ARRAY:
      return (tag.value as bigint[]).map((value) => Number(value));
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// 二进制读取
// ---------------------------------------------------------------------------

class NbtReader {
  private readonly view: DataView;
  private readonly decoder = new TextDecoder('utf-8');
  private offset = 0;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly little: boolean,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private need(count: number): void {
    if (this.offset + count > this.bytes.length) {
      throw new Error(`NBT 数据不完整（意外结束，offset=${this.offset}/${this.bytes.length}）`);
    }
  }

  u8(): number {
    this.need(1);
    return this.view.getUint8(this.offset++);
  }

  i8(): number {
    this.need(1);
    return this.view.getInt8(this.offset++);
  }

  i16(): number {
    this.need(2);
    const value = this.view.getInt16(this.offset, this.little);
    this.offset += 2;
    return value;
  }

  u16(): number {
    this.need(2);
    const value = this.view.getUint16(this.offset, this.little);
    this.offset += 2;
    return value;
  }

  i32(): number {
    this.need(4);
    const value = this.view.getInt32(this.offset, this.little);
    this.offset += 4;
    return value;
  }

  i64(): bigint {
    this.need(8);
    const value = this.view.getBigInt64(this.offset, this.little);
    this.offset += 8;
    return value;
  }

  f32(): number {
    this.need(4);
    const value = this.view.getFloat32(this.offset, this.little);
    this.offset += 4;
    return value;
  }

  f64(): number {
    this.need(8);
    const value = this.view.getFloat64(this.offset, this.little);
    this.offset += 8;
    return value;
  }

  string(): string {
    const length = this.u16();
    this.need(length);
    const slice = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return this.decoder.decode(slice);
  }

  payload(type: TagType): NbtTag {
    switch (type) {
      case TAG_BYTE:
        return { type, value: this.i8() };
      case TAG_SHORT:
        return { type, value: this.i16() };
      case TAG_INT:
        return { type, value: this.i32() };
      case TAG_LONG:
        return { type, value: this.i64() };
      case TAG_FLOAT:
        return { type, value: this.f32() };
      case TAG_DOUBLE:
        return { type, value: this.f64() };
      case TAG_STRING:
        return { type, value: this.string() };
      case TAG_BYTE_ARRAY: {
        const length = this.i32();
        if (length < 0) {
          throw new Error('NBT ByteArray 长度非法');
        }
        const out = new Int8Array(length);
        for (let i = 0; i < length; i += 1) {
          out[i] = this.i8();
        }
        return { type, value: out };
      }
      case TAG_INT_ARRAY: {
        const length = this.i32();
        if (length < 0) {
          throw new Error('NBT IntArray 长度非法');
        }
        const out = new Int32Array(length);
        for (let i = 0; i < length; i += 1) {
          out[i] = this.i32();
        }
        return { type, value: out };
      }
      case TAG_LONG_ARRAY: {
        const length = this.i32();
        if (length < 0) {
          throw new Error('NBT LongArray 长度非法');
        }
        const out: bigint[] = [];
        for (let i = 0; i < length; i += 1) {
          out.push(this.i64());
        }
        return { type, value: out };
      }
      case TAG_LIST: {
        const elementType = this.u8() as TagType;
        const length = this.i32();
        if (length < 0) {
          throw new Error('NBT List 长度非法');
        }
        const items: NbtTag[] = [];
        for (let i = 0; i < length; i += 1) {
          items.push(this.payload(elementType));
        }
        return { type, value: { elementType, items } };
      }
      case TAG_COMPOUND: {
        const entries: NbtCompound = {};
        for (;;) {
          const childType = this.u8() as TagType;
          if (childType === TAG_END) {
            break;
          }
          const name = this.string();
          entries[name] = this.payload(childType);
        }
        return { type, value: entries };
      }
      default:
        throw new Error(`未知的 NBT 标签类型: ${type}`);
    }
  }
}

/**
 * 解析 NBT 根 Compound（忽略根名字）。
 *
 * @param bytes 未压缩的 NBT 字节
 * @param little true=小端（基岩版），false=大端（Java 版）
 */
export function parseNbt(bytes: Uint8Array, little: boolean): NbtCompound {
  const reader = new NbtReader(bytes, little);
  const rootType = reader.u8();
  if (rootType !== TAG_COMPOUND) {
    throw new Error('NBT 根标签不是 Compound');
  }
  reader.string(); // 根名字（通常为空）
  const root = reader.payload(TAG_COMPOUND);
  return root.value as NbtCompound;
}

// ---------------------------------------------------------------------------
// 二进制写入
// ---------------------------------------------------------------------------

class NbtWriter {
  private buffer = new Uint8Array(4096);
  private view = new DataView(this.buffer.buffer);
  private length = 0;
  private readonly encoder = new TextEncoder();

  private ensure(extra: number): void {
    if (this.length + extra <= this.buffer.length) {
      return;
    }
    let capacity = this.buffer.length * 2;
    while (capacity < this.length + extra) {
      capacity *= 2;
    }
    const next = new Uint8Array(capacity);
    next.set(this.buffer.subarray(0, this.length));
    this.buffer = next;
    this.view = new DataView(this.buffer.buffer);
  }

  u8(value: number): void {
    this.ensure(1);
    this.view.setUint8(this.length, value & 0xff);
    this.length += 1;
  }

  i8(value: number): void {
    this.ensure(1);
    this.view.setInt8(this.length, value);
    this.length += 1;
  }

  i16(value: number, little: boolean): void {
    this.ensure(2);
    this.view.setInt16(this.length, value, little);
    this.length += 2;
  }

  u16(value: number, little: boolean): void {
    this.ensure(2);
    this.view.setUint16(this.length, value, little);
    this.length += 2;
  }

  i32(value: number, little: boolean): void {
    this.ensure(4);
    this.view.setInt32(this.length, value, little);
    this.length += 4;
  }

  i64(value: number | bigint, little: boolean): void {
    this.ensure(8);
    const big = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
    this.view.setBigInt64(this.length, big, little);
    this.length += 8;
  }

  f32(value: number, little: boolean): void {
    this.ensure(4);
    this.view.setFloat32(this.length, value, little);
    this.length += 4;
  }

  f64(value: number, little: boolean): void {
    this.ensure(8);
    this.view.setFloat64(this.length, value, little);
    this.length += 8;
  }

  raw(bytes: Uint8Array): void {
    this.ensure(bytes.length);
    this.buffer.set(bytes, this.length);
    this.length += bytes.length;
  }

  string(value: string, little: boolean): void {
    const encoded = this.encoder.encode(value);
    if (encoded.length > 0xffff) {
      throw new Error('NBT 字符串过长');
    }
    this.u16(encoded.length, little);
    this.raw(encoded);
  }

  payload(tag: NbtTag, little: boolean): void {
    switch (tag.type) {
      case TAG_BYTE:
        this.i8(Number(tag.value));
        return;
      case TAG_SHORT:
        this.i16(Number(tag.value), little);
        return;
      case TAG_INT:
        this.i32(Number(tag.value), little);
        return;
      case TAG_LONG:
        this.i64(tag.value as number | bigint, little);
        return;
      case TAG_FLOAT:
        this.f32(Number(tag.value), little);
        return;
      case TAG_DOUBLE:
        this.f64(Number(tag.value), little);
        return;
      case TAG_STRING:
        this.string(String(tag.value), little);
        return;
      case TAG_BYTE_ARRAY: {
        const values = tag.value as Int8Array | number[];
        this.i32(values.length, little);
        for (const value of values) {
          this.i8(Number(value));
        }
        return;
      }
      case TAG_INT_ARRAY: {
        const values = tag.value as Int32Array | number[];
        this.i32(values.length, little);
        for (const value of values) {
          this.i32(Number(value), little);
        }
        return;
      }
      case TAG_LONG_ARRAY: {
        const values = tag.value as Array<number | bigint>;
        this.i32(values.length, little);
        for (const value of values) {
          this.i64(value, little);
        }
        return;
      }
      case TAG_LIST: {
        const { elementType, items } = tag.value as { elementType: TagType; items: NbtTag[] };
        // 空列表保留声明的元素类型（与 nbtlib List[Compound] 写出的 0x0a + 长度 0 一致）
        this.u8(items.length > 0 ? items[0].type : elementType);
        this.i32(items.length, little);
        for (const item of items) {
          this.payload(item, little);
        }
        return;
      }
      case TAG_COMPOUND: {
        const entries = tag.value as NbtCompound;
        for (const [name, value] of Object.entries(entries)) {
          this.u8(value.type);
          this.string(name, little);
          this.payload(value, little);
        }
        this.u8(TAG_END);
        return;
      }
      default:
        throw new Error(`无法写入的 NBT 标签类型: ${tag.type}`);
    }
  }

  finish(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }
}

/**
 * 序列化根 Compound（无名，写出根 tag id + 空名字 + payload）。
 *
 * @param root NBT Compound 键值
 * @param little true=小端（基岩版），false=大端（Java 版）
 */
export function serializeNbt(root: NbtCompound, little: boolean): Uint8Array {
  const writer = new NbtWriter();
  writer.u8(TAG_COMPOUND);
  writer.string('', little);
  writer.payload({ type: TAG_COMPOUND, value: root }, little);
  return writer.finish();
}

// ---------------------------------------------------------------------------
// gzip 辅助
// ---------------------------------------------------------------------------

/** 判断字节流是否为 gzip（魔数 1f 8b）。 */
export function isGzip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/** 若为 gzip 则解压，否则原样返回。 */
export function maybeGunzip(bytes: Uint8Array): Uint8Array {
  return isGzip(bytes) ? gunzipSync(bytes) : bytes;
}

/** gzip 压缩（Java .nbt 结构文件使用）。 */
export function gzipBytes(bytes: Uint8Array): Uint8Array {
  return gzipSync(bytes);
}

/**
 * 把普通 JS 值转成 NBT 标签（用于基岩 blockstate 值）。
 * 对应 Python `mcstructure._state_to_nbt`：bool→Byte，整数→Int，浮点→Float，其余→String。
 */
export function plainToStateTag(value: NbtPlain): NbtTag {
  if (typeof value === 'boolean') {
    return tagByte(value ? 1 : 0);
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) ? tagInt(value) : tagFloat(value);
  }
  return tagString(String(value));
}
