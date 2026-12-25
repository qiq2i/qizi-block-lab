# -*- coding: utf-8 -*-
"""Phase 1 test: verify geometry.py quad construction and UV interpolation."""

import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from giant_block.java.geometry import Vec2, Vec3, Vertex, Quad, element_face_to_quad, quad_uv_at

# Test 1: north face of a full 16-cube
quad = element_face_to_quad([0, 0, 0], [16, 16, 16], "north", {})
print("=== Test 1: north face (0,0,0)-(16,16,16) ===")
for i, v in enumerate(quad.vertices):
    print(f"  v{i}: pos=({v.position.x}, {v.position.y}, {v.position.z}) uv=({v.uv.u}, {v.uv.v})")

# Check: z should be 0 for all vertices
assert all(v.position.z == 0 for v in quad.vertices), "north face z != 0"
# Check UV at center
uv_center = quad_uv_at(quad, 0.5, 0.5)
print(f"  UV at center (0.5,0.5): ({uv_center.u}, {uv_center.v})")
assert abs(uv_center.u - 8.0) < 0.001
assert abs(uv_center.v - 8.0) < 0.001
print("  PASSED")

# Test 2: up face, with custom UV
quad_up = element_face_to_quad([0, 0, 0], [16, 16, 16], "up", {"uv": [8, 0, 16, 16]})
print("\n=== Test 2: up face with uv=[8,0,16,16] ===")
for i, v in enumerate(quad_up.vertices):
    print(f"  v{i}: pos=({v.position.x}, {v.position.y}, {v.position.z}) uv=({v.uv.u}, {v.uv.v})")

# Check: y should be 16 for all vertices
assert all(v.position.y == 16 for v in quad_up.vertices), "up face y != 16"
# Check UV at center
uv_up = quad_uv_at(quad_up, 0.5, 0.5)
print(f"  UV at center (0.5,0.5): ({uv_up.u}, {uv_up.v})")
assert abs(uv_up.u - 12.0) < 0.001  # lerp(8, 16, 0.5) = 12
assert abs(uv_up.v - 8.0) < 0.001   # lerp(0, 16, 0.5) = 8
print("  PASSED")

# Test 3: button size (4x4x2)
quad_button = element_face_to_quad([5, 0, 6], [11, 2, 10], "north", {})
print("\n=== Test 3: button north face (5,0,6)-(11,2,10) ===")
for i, v in enumerate(quad_button.vertices):
    print(f"  v{i}: pos=({v.position.x}, {v.position.y}, {v.position.z}) uv=({v.uv.u}, {v.uv.v})")

# Check: z should be 6
assert all(v.position.z == 6 for v in quad_button.vertices), "button north face z != 6"
# UV at center
uv_btn = quad_uv_at(quad_button, 0.5, 0.5)
print(f"  UV at center (0.5,0.5): ({uv_btn.u}, {uv_btn.v})")
assert abs(uv_btn.u - 8.0) < 0.001
assert abs(uv_btn.v - 8.0) < 0.001
print("  PASSED")

print("\n=== All phase 1 tests PASSED ===")