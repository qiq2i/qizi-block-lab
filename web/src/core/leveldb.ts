/**
 * 基岩版存档 LevelDB WAL 日志读写（LevelDB log format 子集）。
 *
 * 移植自 Python `giant_block/bedrock/leveldb.py`：
 * - 32 KiB block，物理记录头 7 字节 `[crc32c u32 LE][length u16 LE][type u8]`；
 * - 记录类型 1=FULL / 2=FIRST / 3=MIDDLE / 4=LAST，块尾不足 7 字节用 0 填充到下一块；
 * - CRC 输入为 1 字节类型 + payload，采用 CRC-32C（Castagnoli）并按 LevelDB 掩码
 *   `((crc >> 15) | (crc << 17)) + 0xA282EAD8`；
 * - WriteBatch：`[sequence u64 LE][count u32 LE][op...]`，op=1 PUT：
 *   `[varint32 key_len][key][varint32 value_len][value]`。
 */

export const LOG_BLOCK_SIZE = 32768;
export const RECORD_HEADER_SIZE = 7;
export const RECORD_FULL = 1;
export const RECORD_FIRST = 2;
export const RECORD_MIDDLE = 3;
export const RECORD_LAST = 4;
export const OP_PUT = 1;
export const OP_DELETE = 0;

const CRC32C_POLY = 0x82f63b78;
const CRC_MASK_DELTA = 0xa282ead8;

let crcTable: Uint32Array | null = null;

function buildCrcTable(): Uint32Array {
  if (crcTable) {
    return crcTable;
  }
  const table = new Uint32Array(256);
  for (let byte = 0; byte < 256; byte += 1) {
    let crc = byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ CRC32C_POLY : crc >>> 1;
    }
    table[byte] = crc >>> 0;
  }
  crcTable = table;
  return table;
}

/** 计算字节数组的 CRC-32C（Castagnoli）。 */
export function crc32c(bytes: Uint8Array, start = 0, end = bytes.length): number {
  const table = buildCrcTable();
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function crc32cWithPrefix(prefix: number, bytes: Uint8Array): number {
  const table = buildCrcTable();
  let crc = 0xffffffff;
  crc = table[(crc ^ prefix) & 0xff] ^ (crc >>> 8);
  for (let i = 0; i < bytes.length; i += 1) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** LevelDB CRC 掩码。 */
export function maskCrc(crc: number): number {
  return ((((crc >>> 15) | (crc << 17)) >>> 0) + CRC_MASK_DELTA) >>> 0;
}

/** 无符号 varint32 编码。 */
export function encodeVarint32(value: number): Uint8Array {
  const out: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return Uint8Array.from(out);
}

export function decodeVarint32(
  data: Uint8Array,
  offset: number,
): { value: number; nextOffset: number } {
  let result = 0;
  let shift = 0;
  let cursor = offset;
  for (;;) {
    if (cursor >= data.length) {
      throw new Error('varint32 解码越界');
    }
    const byte = data[cursor];
    cursor += 1;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, nextOffset: cursor };
    }
    shift += 7;
  }
}

export interface LogEntry {
  key: Uint8Array;
  value: Uint8Array;
}

export interface LogSnapshot {
  entries: LogEntry[];
  /** 新记录可追加的文件偏移 */
  appendOffset: number;
  /** 已见到的最大 WriteBatch 序号 */
  maxSequence: number;
}

interface PendingBuffer {
  chunks: Uint8Array[];
}

function consumeBatch(batch: Uint8Array, snapshot: LogSnapshot): void {
  if (batch.length < 12) {
    throw new Error('WriteBatch 过短');
  }
  const view = new DataView(batch.buffer, batch.byteOffset, batch.byteLength);
  const sequence = Number(view.getBigUint64(0, true));
  const count = view.getUint32(8, true);
  let offset = 12;
  try {
    for (let i = 0; i < count; i += 1) {
      const op = batch[offset];
      offset += 1;
      const keyLen = decodeVarint32(batch, offset);
      offset = keyLen.nextOffset;
      const key = batch.slice(offset, offset + keyLen.value);
      offset += keyLen.value;
      if (op === OP_PUT) {
        const valueLen = decodeVarint32(batch, offset);
        offset = valueLen.nextOffset;
        const value = batch.slice(offset, offset + valueLen.value);
        offset += valueLen.value;
        snapshot.entries.push({ key, value });
      } else if (op === OP_DELETE) {
        snapshot.entries.push({ key, value: new Uint8Array(0) });
      } else {
        throw new Error(`未知操作码 ${op}`);
      }
    }
  } catch (error) {
    throw new Error(`WriteBatch 解析失败: ${String(error)}`);
  }
  snapshot.maxSequence = Math.max(snapshot.maxSequence, sequence + count - 1);
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) {
    return chunks[0];
  }
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** 解析 LevelDB log 文件字节，返回条目、追加偏移与最大序号。 */
export function parseLog(data: Uint8Array): LogSnapshot {
  const snapshot: LogSnapshot = { entries: [], appendOffset: 0, maxSequence: 0 };
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let position = 0;
  let pending: PendingBuffer | null = null;
  while (position < data.length) {
    const blockRemain = LOG_BLOCK_SIZE - (position % LOG_BLOCK_SIZE);
    if (blockRemain < RECORD_HEADER_SIZE) {
      position += blockRemain;
      continue;
    }
    const storedCrc = view.getUint32(position, true);
    const length = view.getUint16(position + 4, true);
    const recordType = view.getUint8(position + 6);
    if (length > blockRemain - RECORD_HEADER_SIZE) {
      break;
    }
    const payload = data.subarray(position + RECORD_HEADER_SIZE, position + RECORD_HEADER_SIZE + length);
    position += RECORD_HEADER_SIZE + length;
    if (recordType === 0) {
      continue;
    }
    if (maskCrc(crc32cWithPrefix(recordType, payload)) !== storedCrc) {
      throw new Error(`日志记录 CRC 校验失败: offset=${position}`);
    }
    if (recordType === RECORD_FULL) {
      consumeBatch(payload, snapshot);
      pending = null;
    } else if (recordType === RECORD_FIRST) {
      pending = { chunks: [payload.slice()] };
    } else if (recordType === RECORD_MIDDLE) {
      if (!pending) {
        throw new Error(`日志 MIDDLE 记录前缺少 FIRST: offset=${position}`);
      }
      pending.chunks.push(payload.slice());
    } else if (recordType === RECORD_LAST) {
      if (!pending) {
        throw new Error(`日志 LAST 记录前缺少 FIRST: offset=${position}`);
      }
      pending.chunks.push(payload.slice());
      consumeBatch(concatChunks(pending.chunks), snapshot);
      pending = null;
    } else {
      throw new Error(`未知日志记录类型 ${recordType}: offset=${position}`);
    }
  }
  snapshot.appendOffset = position;
  return snapshot;
}

/**
 * 序列化一个 WriteBatch 的操作列表。
 * value 为 `null` 表示删除（op 0，仅 key）；否则为 PUT（op 1，key + value）。
 */
export function serializeBatch(
  sequence: number,
  operations: Array<[Uint8Array, Uint8Array | null]>,
): Uint8Array {
  let total = 12;
  const keyVars: Uint8Array[] = [];
  const valVars: Array<Uint8Array | null> = [];
  for (const [key, value] of operations) {
    const keyVar = encodeVarint32(key.length);
    keyVars.push(keyVar);
    if (value === null) {
      valVars.push(null);
      total += 1 + keyVar.length + key.length;
    } else {
      const valVar = encodeVarint32(value.length);
      valVars.push(valVar);
      total += 1 + keyVar.length + key.length + valVar.length + value.length;
    }
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, BigInt(sequence), true);
  view.setUint32(8, operations.length, true);
  let offset = 12;
  for (let i = 0; i < operations.length; i += 1) {
    const [key, value] = operations[i];
    const valVar = valVars[i];
    out[offset] = value === null ? OP_DELETE : OP_PUT;
    offset += 1;
    out.set(keyVars[i], offset);
    offset += keyVars[i].length;
    out.set(key, offset);
    offset += key.length;
    if (value !== null && valVar !== null) {
      out.set(valVar, offset);
      offset += valVar.length;
      out.set(value, offset);
      offset += value.length;
    }
  }
  return out;
}

/**
 * 在模板 log 末尾追加 WriteBatch（按 32KiB 块切分物理记录并实时计算 CRC）。
 *
 * 与 Python `append_batches` 的物理记录框架完全一致；CRC 直接按字节计算，
 * 对中小结构（< 50MB）速度足够。
 */
export class LogWriter {
  private buffer: Uint8Array;
  private length: number;
  private position: number;

  constructor(initialData: Uint8Array, appendOffset: number) {
    this.buffer = new Uint8Array(Math.max(initialData.length + 65536, appendOffset + 65536));
    this.buffer.set(initialData, 0);
    this.length = initialData.length;
    this.position = appendOffset;
  }

  private ensure(extra: number): void {
    const needed = this.position + extra;
    if (needed <= this.buffer.length) {
      return;
    }
    let capacity = this.buffer.length * 2;
    while (capacity < needed) {
      capacity *= 2;
    }
    const next = new Uint8Array(capacity);
    next.set(this.buffer.subarray(0, this.length));
    this.buffer = next;
  }

  /** 追加一个完整 WriteBatch 字节数组。 */
  appendBatch(batch: Uint8Array): void {
    let offset = 0;
    let firstChunk = true;
    while (offset < batch.length) {
      const blockRemain = LOG_BLOCK_SIZE - (this.position % LOG_BLOCK_SIZE);
      if (blockRemain < RECORD_HEADER_SIZE) {
        this.ensure(blockRemain);
        this.buffer.fill(0, this.position, this.position + blockRemain);
        this.position += blockRemain;
        this.length = Math.max(this.length, this.position);
        continue;
      }
      const capacity = blockRemain - RECORD_HEADER_SIZE;
      const remaining = batch.length - offset;
      const take = Math.min(capacity, remaining);
      const isLast = take === remaining;
      let recordType: number;
      if (firstChunk && isLast) {
        recordType = RECORD_FULL;
      } else if (firstChunk) {
        recordType = RECORD_FIRST;
      } else if (isLast) {
        recordType = RECORD_LAST;
      } else {
        recordType = RECORD_MIDDLE;
      }
      const chunk = batch.subarray(offset, offset + take);
      const crc = maskCrc(crc32cWithPrefix(recordType, chunk));
      this.ensure(RECORD_HEADER_SIZE + take);
      const view = new DataView(this.buffer.buffer, this.position, RECORD_HEADER_SIZE);
      view.setUint32(0, crc, true);
      view.setUint16(4, take, true);
      view.setUint8(6, recordType);
      this.buffer.set(chunk, this.position + RECORD_HEADER_SIZE);
      this.position += RECORD_HEADER_SIZE + take;
      this.length = Math.max(this.length, this.position);
      offset += take;
      firstChunk = false;
    }
  }

  finish(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }
}
