# -*- coding: utf-8 -*-
"""leveldb_mcpe 的单元测试：CRC 组合与两条写入路径的等价性。"""
import os
import random
import shutil
import struct
import tempfile
import unittest
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from giant_block.bedrock.leveldb import (
    append_batches,
    append_record_parts,
    crc32c,
    crc32c_combine,
    decode_varint32,
    encode_varint32,
    parse_log,
    serialize_batch,
)
from giant_block.paths import TEMPLATE_SAVE_DIR

TEMPLATE_LOG = TEMPLATE_SAVE_DIR / "db" / "000005.log"


def batch_to_parts(batch: bytes) -> list[tuple[bytes, int | None]]:
    """把 serialize_batch 产出的批次拆成 (op头部, value) 分片。"""
    _seq, count = struct.unpack_from("<QI", batch, 0)
    offset = 12
    parts: list[tuple[bytes, int | None]] = [(batch[:12], None)]
    for _ in range(count):
        op = batch[offset]
        offset += 1
        key_len, offset = decode_varint32(batch, offset)
        key = batch[offset:offset + key_len]
        offset += key_len
        value_len, offset = decode_varint32(batch, offset)
        value = batch[offset:offset + value_len]
        offset += value_len
        head = bytearray()
        head.append(op)
        head += encode_varint32(len(key))
        head += key
        head += encode_varint32(len(value))
        parts.append((bytes(head), None))
        parts.append((value, crc32c(value)))
    return parts


class Crc32cCombineTest(unittest.TestCase):
    """crc32c_combine 必须满足 crc(A||B) == combine(crc(A), crc(B), len(B))。"""

    def test_combine_random(self) -> None:
        random.seed(42)
        for _ in range(100):
            a = os.urandom(random.randint(0, 100000))
            b = os.urandom(random.randint(0, 100000))
            combined = crc32c_combine(crc32c(a), crc32c(b), len(b))
            self.assertEqual(combined, crc32c(a + b),
                             f"lenA={len(a)} lenB={len(b)}")


class AppendPartsEquivalenceTest(unittest.TestCase):
    """append_record_parts 必须与 append_batches 产出完全一致的日志字节。"""

    def test_byte_identical_output(self) -> None:
        random.seed(42)
        batches = [
            serialize_batch(1000 + i, [
                (f"key-{i}-{j}".encode(), os.urandom(random.randint(100, 8000)))
                for j in range(random.randint(1, 30))
            ])
            for i in range(30)
        ]
        with tempfile.TemporaryDirectory() as tmp:
            old_log = Path(tmp) / "old.log"
            new_log = Path(tmp) / "new.log"
            shutil.copy(TEMPLATE_LOG, old_log)
            shutil.copy(TEMPLATE_LOG, new_log)
            append_batches(old_log, batches)
            append_record_parts(new_log, [batch_to_parts(b) for b in batches])
            self.assertEqual(old_log.read_bytes(), new_log.read_bytes())
            snapshot = parse_log(new_log.read_bytes())
            self.assertEqual(len(snapshot.entries), 148 + sum(
                len(batch_to_parts(b)) // 2 for b in batches))


if __name__ == "__main__":
    unittest.main()
