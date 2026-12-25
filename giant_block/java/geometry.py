# -*- coding: utf-8 -*-
"""Geometry primitives for Minecraft block model voxelization."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Sequence


@dataclass
class Vec2:
    """2D vector, typically used for UV coordinates."""
    u: float
    v: float


@dataclass
class Vec3:
    """3D vector, typically used for positions."""
    x: float
    y: float
    z: float


def dot(a: Vec3, b: Vec3) -> float:
    """Dot product of two 3D vectors."""
    return a.x * b.x + a.y * b.y + a.z * b.z


def cross(a: Vec3, b: Vec3) -> Vec3:
    """Cross product of two 3D vectors."""
    return Vec3(
        a.y * b.z - a.z * b.y,
        a.z * b.x - a.x * b.z,
        a.x * b.y - a.y * b.x,
    )


def lerp(a: float, b: float, t: float) -> float:
    """Linear interpolation between a and b by factor t."""
    return a + (b - a) * t


@dataclass
class Vertex:
    """A 3D vertex with associated UV coordinates."""
    position: Vec3
    uv: Vec2


@dataclass
class Quad:
    """A quadrilateral face defined by 4 vertices.

    Vertices are ordered in a consistent winding:
      v0 -- v1
      |      |
      v3 -- v2

    UV coordinates are bilinearly interpolated across the quad.
    """
    vertices: Sequence[Vertex]  # length must be 4

    def __post_init__(self) -> None:
        if len(self.vertices) != 4:
            raise ValueError(f"Quad requires exactly 4 vertices, got {len(self.vertices)}")


def _rotate_x(p: Vec3, angle_deg: float, origin: Vec3) -> Vec3:
    """Rotate point p around X axis by angle (degrees)."""
    rad = math.radians(angle_deg)
    c, s = math.cos(rad), math.sin(rad)
    dy = p.y - origin.y
    dz = p.z - origin.z
    return Vec3(p.x, origin.y + dy * c - dz * s, origin.z + dy * s + dz * c)


def _rotate_y(p: Vec3, angle_deg: float, origin: Vec3) -> Vec3:
    """Rotate point p around Y axis by angle (degrees)."""
    rad = math.radians(angle_deg)
    c, s = math.cos(rad), math.sin(rad)
    dx = p.x - origin.x
    dz = p.z - origin.z
    return Vec3(origin.x + dx * c + dz * s, p.y, origin.z - dx * s + dz * c)


def _rotate_z(p: Vec3, angle_deg: float, origin: Vec3) -> Vec3:
    """Rotate point p around Z axis by angle (degrees)."""
    rad = math.radians(angle_deg)
    c, s = math.cos(rad), math.sin(rad)
    dx = p.x - origin.x
    dy = p.y - origin.y
    return Vec3(origin.x + dx * c - dy * s, origin.y + dx * s + dy * c, p.z)


def rotate_element(
    point: Vec3,
    origin: Vec3,
    axis: str,
    angle: float,
    rescale: bool = False,
) -> Vec3:
    """Rotate a point around an element rotation.

    If rescale=True, apply non-uniform scaling along the axes
    perpendicular to the rotation axis so that the element's projection
    onto world axes is preserved. Scale factor = 1 / max(|cosθ|, |sinθ|).

    Args:
        point: The point to rotate.
        origin: Rotation center.
        axis: Rotation axis ('x', 'y', or 'z').
        angle: Rotation angle in degrees.
        rescale: Whether to apply rescaling (default False).

    Returns:
        Rotated (and optionally rescaled) point.
    """
    rad = math.radians(angle)
    c = math.cos(rad)
    s = math.sin(rad)

    # Translate to origin
    px = point.x - origin.x
    py = point.y - origin.y
    pz = point.z - origin.z

    # Apply rotation
    if axis == "y":
        rx = px * c + pz * s
        ry = py
        rz = -px * s + pz * c
        # For Y-axis rotation, rescale applies to X and Z
        if rescale:
            scale = 1.0 / max(abs(c), abs(s))
            rx *= scale
            rz *= scale
    elif axis == "x":
        rx = px
        ry = py * c - pz * s
        rz = py * s + pz * c
        if rescale:
            scale = 1.0 / max(abs(c), abs(s))
            ry *= scale
            rz *= scale
    elif axis == "z":
        rx = px * c - py * s
        ry = px * s + py * c
        rz = pz
        if rescale:
            scale = 1.0 / max(abs(c), abs(s))
            rx *= scale
            ry *= scale
    else:
        return Vec3(point.x, point.y, point.z)

    # Translate back
    return Vec3(rx + origin.x, ry + origin.y, rz + origin.z)


def element_face_to_quad(
    element_from: Sequence[float],
    element_to: Sequence[float],
    face_name: str,
    face_data: dict,
) -> Quad:
    """Convert a Minecraft model element face to a Quad.

    Vertex order follows the official Minecraft specification:
      v0 = model face start (UV start corner [u0, v0])
      v1 = fixed texture-u, move along model surface
      v2 = model face end (UV end corner [u1, v1])
      v3 = fixed texture-v, move along model surface

    Args:
        element_from: [x, y, z] lower corner of the element.
        element_to: [x, y, z] upper corner of the element.
        face_name: One of 'north', 'south', 'east', 'west', 'up', 'down'.
        face_data: Face dictionary from the model JSON, may contain 'uv'.

    Returns:
        A Quad with 4 vertices positioned in 3D space with UV coordinates.
    """
    fx, fy, fz = element_from
    tx, ty, tz = element_to

    # Default UV covers the entire texture
    uv_raw = face_data.get("uv", [0, 0, 16, 16])
    u0, v0u, u1, v1 = uv_raw  # v0 as a variable name conflicts with Vec2 attr

    uv_coords_raw = [Vec2(u0, v0u), Vec2(u1, v0u), Vec2(u1, v1), Vec2(u0, v1)]

    # Apply face UV rotation (any angle, in degrees).
    # Rotates UV coordinates around their center point.
    # This is a 2D rotation in UV space, honoring the Wiki spec.
    rot = face_data.get("rotation", 0)
    if rot != 0:
        rad = math.radians(-rot)
        cu = (u0 + u1) / 2.0
        cv = (v0u + v1) / 2.0
        c, s = math.cos(rad), math.sin(rad)
        def _rot_uv(uv: Vec2) -> Vec2:
            du = uv.u - cu
            dv = uv.v - cv
            return Vec2(cu + du * c - dv * s, cv + du * s + dv * c)
        uv_coords = [_rot_uv(uv) for uv in uv_coords_raw]
    else:
        uv_coords = uv_coords_raw

    # Face vertex definitions following Minecraft's face vertex ordering:
    # v0: model face start → UV start [u0,v0]
    # v1: fixed v, move u → UV mid [u1,v0]
    # v2: model face end → UV end [u1,v1]
    # v3: fixed u, move v → UV mid [u0,v1]

    if face_name == "north":
        # Face at z = fz (visible from -z)
        # Start = [x2, y2, z1], End = [x1, y1, z1]
        positions = [
            Vec3(tx, ty, fz),  # v0: start
            Vec3(fx, ty, fz),  # v1: start → move u (x direction)
            Vec3(fx, fy, fz),  # v2: end
            Vec3(tx, fy, fz),  # v3: end → move v (y direction)
        ]
    elif face_name == "south":
        # Face at z = tz (visible from +z)
        # Start = [x1, y2, z2], End = [x2, y1, z2]
        positions = [
            Vec3(fx, ty, tz),  # v0: start
            Vec3(tx, ty, tz),  # v1: start → move u (x direction)
            Vec3(tx, fy, tz),  # v2: end
            Vec3(fx, fy, tz),  # v3: end → move v (y direction)
        ]
    elif face_name == "east":
        # Face at x = tx (visible from +x)
        # Start = [x2, y2, z2], End = [x2, y1, z1]
        # Texture mapping: u from 16-z2 to 16-z1 (u reverses z direction)
        positions = [
            Vec3(tx, ty, tz),  # v0: start
            Vec3(tx, ty, fz),  # v1: start → move u (z direction)
            Vec3(tx, fy, fz),  # v2: end
            Vec3(tx, fy, tz),  # v3: end → move v (y direction)
        ]
    elif face_name == "west":
        # Face at x = fx (visible from -x)
        # Start = [x1, y2, z1], End = [x1, y1, z2]
        # Texture mapping: u from z1 to z2 (u follows z direction)
        positions = [
            Vec3(fx, ty, fz),  # v0: start
            Vec3(fx, ty, tz),  # v1: start → move u (z direction)
            Vec3(fx, fy, tz),  # v2: end
            Vec3(fx, fy, fz),  # v3: end → move v (y direction)
        ]
    elif face_name == "up":
        # Face at y = ty (visible from +y)
        # Start = [x1, y2, z1], End = [x2, y2, z2]
        # Texture mapping: u from x1 to x2, v from z1 to z2
        positions = [
            Vec3(fx, ty, fz),  # v0: start
            Vec3(tx, ty, fz),  # v1: start → move u (x direction)
            Vec3(tx, ty, tz),  # v2: end
            Vec3(fx, ty, tz),  # v3: end → move v (z direction)
        ]
    elif face_name == "down":
        # Face at y = fy (visible from -y)
        # Start = [x1, y1, z2], End = [x2, y1, z1]
        # Texture mapping: u from x1 to x2, v from 16-z2 to 16-z1 (v reverses z)
        positions = [
            Vec3(fx, fy, tz),  # v0: start
            Vec3(tx, fy, tz),  # v1: start → move u (x direction)
            Vec3(tx, fy, fz),  # v2: end
            Vec3(fx, fy, fz),  # v3: end → move v (z direction)
        ]
    else:
        raise ValueError(f"Unknown face name: {face_name}")

    vertices = [Vertex(pos, uv) for pos, uv in zip(positions, uv_coords)]
    return Quad(vertices)


def rotate_model_quad(
    quad: Quad,
    x_rot: int = 0,
    y_rot: int = 0,
    uvlock: bool = False,
) -> Quad:
    """Apply model-level rotation (from blockstate variant) to a quad.

    Per Minecraft Wiki:
      - First rotate around Y axis clockwise by y_rot degrees around [8,8,8]
      - Then rotate around X axis clockwise by x_rot degrees around [8,8,8]
      - Rotation angles must be multiples of 90 (accepted: 0, 90, 180, 270)

    If uvlock=True, UV coordinates are rotated in the opposite direction
    around texture center [8, 8] to keep the texture visually unchanged.

    Args:
        quad: Input quad.
        x_rot: X-axis rotation (degrees, clockwise, multiple of 90).
        y_rot: Y-axis rotation (degrees, clockwise, multiple of 90).
        uvlock: If True, rotate UVs opposite to model rotation.

    Returns:
        Rotated quad.
    """
    origin = Vec3(8.0, 8.0, 8.0)

    # Apply rotation to vertex positions: X first, then Y
    new_vertices = []
    for v in quad.vertices:
        pos = v.position
        # X rotation (clockwise = -angle for our rotate_element)
        if x_rot != 0:
            pos = rotate_element(pos, origin, "x", -x_rot)
        # Y rotation
        if y_rot != 0:
            pos = rotate_element(pos, origin, "y", -y_rot)

        uv = v.uv
        # If uvlock, rotate UV opposite to model rotation
        if uvlock:
            uv_center = 8.0, 8.0
            total_angle = 0
            if y_rot != 0:
                # Y rotation affects UV u-v plane in UV space
                # For uvlock, UV rotates opposite to model rotation
                total_angle -= -y_rot  # opposite of clockwise = counter-clockwise
            # Apply UV rotation
            if total_angle != 0:
                rad = math.radians(total_angle)
                cu, cv = 8.0, 8.0
                du = uv.u - cu
                dv = uv.v - cv
                c, s = math.cos(rad), math.sin(rad)
                uv = Vec2(cu + du * c - dv * s, cv + du * s + dv * c)

        new_vertices.append(Vertex(pos, uv))

    return Quad(new_vertices)


def quad_uv_at(quad: Quad, alpha: float, beta: float) -> Vec2:
    """Bilinearly interpolate UV coordinates on a quad.

    Args:
        quad: The Quad to interpolate on.
        alpha: Parameter along the first edge (0 = v0, 1 = v1).
        beta: Parameter along the second edge (0 = v0, 1 = v3).

    Returns:
        Interpolated UV coordinate.
    """
    v0, v1, v2, v3 = quad.vertices

    # Bilinear interpolation: interpolate along first edge, then second
    top = Vec2(lerp(v0.uv.u, v1.uv.u, alpha), lerp(v0.uv.v, v1.uv.v, alpha))
    bottom = Vec2(lerp(v3.uv.u, v2.uv.u, alpha), lerp(v3.uv.v, v2.uv.v, alpha))

    return Vec2(lerp(top.u, bottom.u, beta), lerp(top.v, bottom.v, beta))