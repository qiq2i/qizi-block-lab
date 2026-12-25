# -*- coding: utf-8 -*-
"""Little-endian NBT serialization for Bedrock Edition data.

nbtlib (2.0.4) parses little-endian NBT correctly (string lengths read as
LE u16) but its ``File.write`` always emits string lengths big-endian, which
Bedrock's LevelDB and level.dat cannot read. This module reads with nbtlib
and re-serializes with Bedrock-correct little-endian encoding:

- String: ``[length u16 LE][utf-8 bytes]``
- Byte/Short/Int/Long: ``b/B/h/q`` LE
- Float/Double: ``f/d`` LE
- List: ``[item tag id u8][count i32 LE][unnamed items...]`` (empty list
  uses TAG_End item id 0)
- ByteArray/IntArray/LongArray: ``[count i32 LE][elements...]``

Use ``roundtrip_is_lossless`` to verify byte-exact round-tripping against
engine-produced payloads (e.g. the template level.dat).
"""

from __future__ import annotations

import io
import struct
from typing import Any

import nbtlib

#: NBT tag type ids (standard NBT).
TAG_END = 0
TAG_BYTE = 1
TAG_SHORT = 2
TAG_INT = 3
TAG_LONG = 4
TAG_FLOAT = 5
TAG_DOUBLE = 6
TAG_BYTE_ARRAY = 7
TAG_STRING = 8
TAG_LIST = 9
TAG_COMPOUND = 10
TAG_INT_ARRAY = 11
TAG_LONG_ARRAY = 12

#: Exact nbtlib tag class -> NBT tag id (order matters: check scalar tags
#: before their Python base types int/float).
_TAG_IDS: list[tuple[type, int]] = [
    (nbtlib.Byte, TAG_BYTE),
    (nbtlib.Short, TAG_SHORT),
    (nbtlib.Int, TAG_INT),
    (nbtlib.Long, TAG_LONG),
    (nbtlib.Float, TAG_FLOAT),
    (nbtlib.Double, TAG_DOUBLE),
    (nbtlib.ByteArray, TAG_BYTE_ARRAY),
    (nbtlib.String, TAG_STRING),
    (nbtlib.List, TAG_LIST),
    (nbtlib.Compound, TAG_COMPOUND),
    (nbtlib.IntArray, TAG_INT_ARRAY),
    (nbtlib.LongArray, TAG_LONG_ARRAY),
]


def tag_id_of(value: Any) -> int:
    """Return the NBT tag id for an nbtlib tag instance.

    Uses isinstance matching because nbtlib creates dynamic subclasses for
    typed lists (e.g. ``List[Int]``); scalar tags are checked first since
    they share Python base types (int/float).
    """
    for tag_class, tag_id in _TAG_IDS:
        if isinstance(value, tag_class):
            return tag_id
    raise TypeError(f"无法识别的 NBT 标签类型: {type(value).__name__}")


def _encode_string(value: str) -> bytes:
    """Encode a string as [u16 LE length][utf-8 bytes]."""
    raw = value.encode("utf-8")
    return struct.pack("<H", len(raw)) + raw


def _encode_payload(value: Any, tag_id: int) -> bytes:
    """Encode a tag payload (no name, no type byte) in Bedrock little-endian."""
    if tag_id == TAG_BYTE:
        return struct.pack("<b", int(value))
    if tag_id == TAG_SHORT:
        return struct.pack("<h", int(value))
    if tag_id == TAG_INT:
        return struct.pack("<i", int(value))
    if tag_id == TAG_LONG:
        return struct.pack("<q", int(value))
    if tag_id == TAG_FLOAT:
        return struct.pack("<f", float(value))
    if tag_id == TAG_DOUBLE:
        return struct.pack("<d", float(value))
    if tag_id == TAG_STRING:
        return _encode_string(str(value))
    if tag_id in (TAG_BYTE_ARRAY, TAG_INT_ARRAY, TAG_LONG_ARRAY):
        fmt = {TAG_BYTE_ARRAY: "<b", TAG_INT_ARRAY: "<i", TAG_LONG_ARRAY: "<q"}[tag_id]
        out = struct.pack("<i", len(value))
        for item in value:
            out += struct.pack(fmt, int(item))
        return out
    if tag_id == TAG_LIST:
        if len(value) == 0:
            return struct.pack("<Bi", TAG_END, 0)
        item_id = tag_id_of(value[0])
        out = struct.pack("<Bi", item_id, len(value))
        for item in value:
            out += _encode_payload(item, item_id)
        return out
    if tag_id == TAG_COMPOUND:
        out = b""
        for key, item in value.items():
            item_id = tag_id_of(item)
            out += bytes([item_id]) + _encode_string(str(key)) + _encode_payload(item, item_id)
        return out + bytes([TAG_END])
    raise TypeError(f"无法编码的 NBT 标签 id: {tag_id}")


def serialize_root(root: nbtlib.Compound) -> bytes:
    """Serialize a parsed NBT root compound (unnamed) to Bedrock little-endian bytes."""
    return bytes([TAG_COMPOUND]) + _encode_string("") + _encode_payload(root, TAG_COMPOUND)


def parse_root(payload: bytes) -> nbtlib.Compound:
    """Parse Bedrock little-endian NBT payload into an nbtlib Compound."""
    return nbtlib.File.parse(io.BytesIO(payload), byteorder="little")


def roundtrip_is_lossless(payload: bytes) -> bool:
    """Check that parse -> serialize reproduces the payload byte-exactly."""
    return serialize_root(parse_root(payload)) == payload
