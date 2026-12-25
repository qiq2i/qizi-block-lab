# -*- coding: utf-8 -*-
"""Minimal reader/appender for Mojang's LevelDB WAL log files.

Minecraft Bedrock worlds store their LevelDB database in ``db/``. The empty
template save contains only a write-ahead log (``db/000005.log``) with no
compacted .sst tables, so new records can be injected by appending valid
LevelDB log records to the end of that file. On world open, the engine
replays the log and merges the new records into its memtable.

Format (verified byte-by-byte against the 空存档 template):
- Log file is split into 32 KiB blocks; each physical record is
  ``[crc32 u32 LE][length u16 LE][type u8][payload]`` with a 7-byte header.
- CRC is CRC-32C (Castagnoli), masked like standard LevelDB:
  ``mask(crc) = ((crc >> 15) | (crc << 17)) + 0xA282EAD8``.
- Record types: 1=FULL, 2=FIRST, 3=MIDDLE, 4=LAST. The remaining <7 bytes
  of a block are zero-filled.
- Each logical record is a WriteBatch:
  ``[sequence u64 LE][count u32 LE][op...]``; op 1 = put
  ``[varint32 keylen][key][varint32 vallen][value]``, op 0 = delete.

For very large worlds, :func:`append_record_parts` composes record CRCs
from cached part CRCs via zlib's crc32_combine GF(2) matrix algorithm
(adapted to the CRC-32C polynomial), avoiding byte-by-byte hashing of
repeated payload material.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable

#: LevelDB log block size (bytes).
LOG_BLOCK_SIZE = 32768

#: Physical record header size: crc32 (4) + length (2) + type (1).
RECORD_HEADER_SIZE = 7

#: Physical record types (standard LevelDB).
RECORD_FULL = 1
RECORD_FIRST = 2
RECORD_MIDDLE = 3
RECORD_LAST = 4

#: CRC-32C (Castagnoli) polynomial, reflected.
CRC32C_POLY = 0x82F63B78

#: Masking constant from LevelDB's crc32c::Mask.
CRC_MASK_DELTA = 0xA282EAD8

#: WriteBatch operation codes.
OP_PUT = 1
OP_DELETE = 0

_CRC_TABLE: list[int] = []


def _build_crc_table() -> None:
    """Build the 256-entry CRC-32C lookup table once."""
    global _CRC_TABLE
    if _CRC_TABLE:
        return
    table: list[int] = []
    for byte in range(256):
        crc = byte
        for _ in range(8):
            crc = (crc >> 1) ^ (CRC32C_POLY if crc & 1 else 0)
        table.append(crc)
    _CRC_TABLE = table


def crc32c(data: bytes) -> int:
    """Compute the CRC-32C checksum of data using a lookup table."""
    _build_crc_table()
    crc = 0xFFFFFFFF
    table = _CRC_TABLE
    for byte in data:
        crc = table[(crc ^ byte) & 0xFF] ^ (crc >> 8)
    return crc ^ 0xFFFFFFFF


def mask_crc(crc: int) -> int:
    """Apply LevelDB's crc32c masking (rotate right 15, add delta)."""
    return (((crc >> 15) | (crc << 17)) + CRC_MASK_DELTA) & 0xFFFFFFFF


def encode_varint32(value: int) -> bytes:
    """Encode an unsigned varint32 (LevelDB base-128 encoding)."""
    out = bytearray()
    while value >= 0x80:
        out.append((value & 0x7F) | 0x80)
        value >>= 7
    out.append(value)
    return bytes(out)


def decode_varint32(data: bytes, offset: int) -> tuple[int, int]:
    """Decode a varint32 at offset; return (value, new_offset)."""
    result = 0
    shift = 0
    while True:
        if offset >= len(data):
            raise ValueError("varint32 解码越界")
        byte = data[offset]
        offset += 1
        result |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return result, offset
        shift += 7


@dataclass
class LogEntry:
    """One key/value record read from a LevelDB log."""

    key: bytes
    value: bytes


@dataclass
class LogSnapshot:
    """Result of parsing a log file: entries, append position and max sequence."""

    entries: list[LogEntry] = field(default_factory=list)
    append_offset: int = 0  # File offset where new records can be appended.
    max_sequence: int = 0  # Highest WriteBatch sequence number seen.


def parse_log(data: bytes) -> LogSnapshot:
    """Parse a LevelDB log file.

    Returns:
        LogSnapshot with all key/value entries, the offset at which new
        physical records may be appended, and the highest sequence number.
    """
    snapshot = LogSnapshot()
    position = 0
    pending = b""
    while position < len(data):
        block_remain = LOG_BLOCK_SIZE - (position % LOG_BLOCK_SIZE)
        if block_remain < RECORD_HEADER_SIZE:
            # Trailer: skip zero padding to the next block boundary.
            position += block_remain
            continue
        stored_crc, length, record_type = struct.unpack_from("<IHB", data, position)
        if length > block_remain - RECORD_HEADER_SIZE:
            # Corrupted/truncated record: treat as end of log.
            break
        payload = data[position + RECORD_HEADER_SIZE:position + RECORD_HEADER_SIZE + length]
        position += RECORD_HEADER_SIZE + length
        if record_type == 0:
            continue  # zero padding inside a block
        if mask_crc(crc32c(bytes([record_type]) + payload)) != stored_crc:
            raise ValueError(f"日志记录 CRC 校验失败: offset={position}")
        if record_type == RECORD_FULL:
            _consume_batch(payload, snapshot)
            pending = b""
        elif record_type == RECORD_FIRST:
            pending = payload
        elif record_type == RECORD_MIDDLE:
            pending += payload
        elif record_type == RECORD_LAST:
            pending += payload
            _consume_batch(pending, snapshot)
            pending = b""
        else:
            raise ValueError(f"未知日志记录类型 {record_type}: offset={position}")
    snapshot.append_offset = position
    return snapshot


def _consume_batch(batch: bytes, snapshot: LogSnapshot) -> None:
    """Parse one WriteBatch and append its put operations to the snapshot."""
    if len(batch) < 12:
        raise ValueError("WriteBatch 过短")
    sequence, count = struct.unpack_from("<QI", batch, 0)
    offset = 12
    try:
        for _ in range(count):
            op = batch[offset]
            offset += 1
            key_len, offset = decode_varint32(batch, offset)
            key = batch[offset:offset + key_len]
            offset += key_len
            if op == OP_PUT:
                value_len, offset = decode_varint32(batch, offset)
                value = batch[offset:offset + value_len]
                offset += value_len
                snapshot.entries.append(LogEntry(key=key, value=value))
            elif op == OP_DELETE:
                snapshot.entries.append(LogEntry(key=key, value=b""))
            else:
                raise ValueError(f"未知操作码 {op}")
    except (IndexError, ValueError) as exc:
        raise ValueError(f"WriteBatch 解析失败: {exc}") from exc
    snapshot.max_sequence = max(snapshot.max_sequence, sequence + count - 1)


def serialize_batch(sequence: int, operations: list[tuple[bytes, bytes | None]]) -> bytes:
    """Serialize a WriteBatch; ``value=None`` encodes a delete (op 0, key only)."""
    out = bytearray()
    out += struct.pack("<QI", sequence, len(operations))
    for key, value in operations:
        if value is None:
            out.append(OP_DELETE)
            out += encode_varint32(len(key))
            out += key
            continue
        out.append(OP_PUT)
        out += encode_varint32(len(key))
        out += key
        out += encode_varint32(len(value))
        out += value
    return bytes(out)


def append_batches(log_path: Path, batches: Iterable[bytes]) -> None:
    """Append serialized WriteBatches to a LevelDB log file.

    Physical records are framed into 32 KiB blocks with masked CRC-32C
    checksums; oversized batches are split into FIRST/MIDDLE/LAST records.

    Args:
        log_path: Path to the .log file.
        batches: Iterable of serialized WriteBatch payloads (serialize_batch).
    """
    snapshot = parse_log(log_path.read_bytes())
    position = snapshot.append_offset
    with log_path.open("r+b") as handle:
        handle.seek(position)
        for batch in batches:
            remaining = batch
            first_chunk = True
            while remaining:
                block_remain = LOG_BLOCK_SIZE - (position % LOG_BLOCK_SIZE)
                if block_remain < RECORD_HEADER_SIZE:
                    # Trailer too small for a header: zero-fill to next block.
                    handle.write(b"\x00" * block_remain)
                    position += block_remain
                    continue
                capacity = block_remain - RECORD_HEADER_SIZE
                chunk, rest = remaining[:capacity], remaining[capacity:]
                if first_chunk and not rest:
                    record_type = RECORD_FULL
                elif first_chunk:
                    record_type = RECORD_FIRST
                elif not rest:
                    record_type = RECORD_LAST
                else:
                    record_type = RECORD_MIDDLE
                crc = mask_crc(crc32c(bytes([record_type]) + chunk))
                handle.write(struct.pack("<IHB", crc, len(chunk), record_type))
                handle.write(chunk)
                position += RECORD_HEADER_SIZE + len(chunk)
                remaining = rest
                first_chunk = False


def read_all(log_path: Path) -> LogSnapshot:
    """Read a log file and return its snapshot (entries + metadata)."""
    return parse_log(log_path.read_bytes())


# ---------------------------------------------------------------------------
# Fast batch appending with CRC composition
# ---------------------------------------------------------------------------

#: Operator shifting a CRC state by 2^k zero bytes, built lazily by squaring.
_SHIFT_OPERATORS: list[list[int]] = []

#: Cached operator lists (LSB-first) for each encountered length.
_SHIFT_OPERATOR_LISTS: dict[int, list[list[int]]] = {}


def _gf2_matrix_times(mat: list[int], vec: int) -> int:
    """Multiply a 32x32 GF(2) matrix (row list) by a 32-bit vector."""
    result = 0
    index = 0
    while vec:
        if vec & 1:
            result ^= mat[index]
        vec >>= 1
        index += 1
    return result


def _gf2_matrix_square(mat: list[int]) -> list[int]:
    """Square a GF(2) matrix (zlib crc32_combine helper)."""
    return [_gf2_matrix_times(mat, mat[n]) for n in range(32)]


def _shift_operator(k: int) -> list[int]:
    """Matrix operator shifting a CRC state by 2^k zero bytes."""
    if not _SHIFT_OPERATORS:
        # Operator for one zero BIT (zlib crc32_combine initialization).
        single_bit = [0] * 32
        single_bit[0] = CRC32C_POLY
        row = 1
        for n in range(1, 32):
            single_bit[n] = row
            row <<= 1
        # Operator for one zero BYTE = one-bit operator applied 8 times.
        _SHIFT_OPERATORS.append(
            _gf2_matrix_square(_gf2_matrix_square(_gf2_matrix_square(single_bit)))
        )
    while len(_SHIFT_OPERATORS) <= k:
        _SHIFT_OPERATORS.append(_gf2_matrix_square(_SHIFT_OPERATORS[-1]))
    return _SHIFT_OPERATORS[k]


def _shift_operator_list(len2: int) -> list[list[int]]:
    """Operators applying each set bit of len2 (LSB-first), cached per length."""
    cached = _SHIFT_OPERATOR_LISTS.get(len2)
    if cached is not None:
        return cached
    operators: list[list[int]] = []
    n = len2
    k = 0
    while n:
        if n & 1:
            operators.append(_shift_operator(k))
        n >>= 1
        k += 1
    _SHIFT_OPERATOR_LISTS[len2] = operators
    return operators


def crc32c_combine(crc1: int, crc2: int, len2: int) -> int:
    """Combine two raw CRC-32C values: crc(A||B) given crc(A), crc(B), len(B).

    Follows zlib's crc32_combine algorithm; inputs/outputs use the same
    convention as :func:`crc32c` (init 0xFFFFFFFF, final XOR 0xFFFFFFFF).
    """
    if len2 <= 0:
        return crc1
    crc = crc1
    for operator in _shift_operator_list(len2):
        crc = _gf2_matrix_times(operator, crc)
    return crc ^ crc2


def append_record_parts(
    log_path: Path,
    batches: Iterable[list[tuple[bytes, int | None]]],
) -> None:
    """Append WriteBatches given as lists of parts with cached CRCs.

    Each batch is ``[(part_bytes, raw_crc_or_None), ...]``; the batch bytes
    are the concatenation of its parts. ``raw_crc`` is the unmasked
    :func:`crc32c` value of ``part_bytes``; ``None`` parts are hashed on
    demand and memoized by object identity (the cache keeps strong
    references so ids remain valid). Record CRCs are composed from part
    CRCs with :func:`crc32c_combine`, avoiding re-hashing repeated payload
    material.

    Physical record framing (32 KiB blocks, FIRST/MIDDLE/LAST splitting,
    zero trailers) is identical to :func:`append_batches`.
    """
    snapshot = parse_log(log_path.read_bytes())
    position = snapshot.append_offset
    part_crc_cache: dict[int, int] = {}  # id(part bytes) -> raw crc
    kept_alive: list[bytes] = []  # keeps id() keys valid
    with log_path.open("r+b") as handle:
        handle.seek(position)
        for parts in batches:
            part_index = 0
            part_offset = 0  # offset within the current part
            batch_start = True
            while part_index < len(parts):
                block_remain = LOG_BLOCK_SIZE - (position % LOG_BLOCK_SIZE)
                if block_remain < RECORD_HEADER_SIZE:
                    handle.write(b"\x00" * block_remain)
                    position += block_remain
                    continue
                capacity = block_remain - RECORD_HEADER_SIZE

                # Probe how many part bytes fit in this record's payload.
                probe_index = part_index
                probe_offset = part_offset
                remaining_capacity = capacity
                segments: list[tuple[int, int]] = []  # (raw crc, byte length)
                while remaining_capacity > 0 and probe_index < len(parts):
                    data = parts[probe_index][0]
                    avail = len(data) - probe_offset
                    if avail <= 0:
                        probe_index += 1
                        probe_offset = 0
                        continue
                    take = min(avail, remaining_capacity)
                    if probe_offset == 0 and take == len(data):
                        segments.append((_part_crc(data, part_crc_cache, kept_alive), take))
                    else:
                        segments.append((crc32c(data[probe_offset:probe_offset + take]), take))
                    remaining_capacity -= take
                    probe_offset += take
                    if probe_offset >= len(data):
                        probe_index += 1
                        probe_offset = 0
                payload_len = capacity - remaining_capacity
                batch_end = probe_index >= len(parts) and probe_offset == 0

                if batch_start and batch_end:
                    record_type = RECORD_FULL
                elif batch_start:
                    record_type = RECORD_FIRST
                elif batch_end:
                    record_type = RECORD_LAST
                else:
                    record_type = RECORD_MIDDLE

                # Compose the record CRC from the type byte + segment CRCs
                # in order (the CRC input is type_byte + payload).
                composed = crc32c(bytes([record_type]))
                for seg_crc, seg_len in segments:
                    composed = crc32c_combine(composed, seg_crc, seg_len)
                crc = mask_crc(composed)
                handle.write(struct.pack("<IHB", crc, payload_len, record_type))

                # Write the payload bytes for this record.
                write_index = part_index
                write_offset = part_offset
                written = 0
                while written < payload_len:
                    data = parts[write_index][0]
                    avail = len(data) - write_offset
                    if avail <= 0:
                        write_index += 1
                        write_offset = 0
                        continue
                    take = min(avail, payload_len - written)
                    handle.write(data[write_offset:write_offset + take])
                    written += take
                    write_offset += take
                    if write_offset >= len(data):
                        write_index += 1
                        write_offset = 0
                position += RECORD_HEADER_SIZE + payload_len
                part_index = write_index
                part_offset = write_offset
                batch_start = False


def _part_crc(data: bytes, crc_cache: dict[int, int], kept_alive: list[bytes]) -> int:
    """Memoized raw CRC-32C of a part, keyed by the bytes object identity.

    The cache holds strong references to the bytes objects so ids stay valid.
    """
    key = id(data)
    crc = crc_cache.get(key)
    if crc is None:
        crc = crc32c(data)
        crc_cache[key] = crc
        kept_alive.append(data)
    return crc
