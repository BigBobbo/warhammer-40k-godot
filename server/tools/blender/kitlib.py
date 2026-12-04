"""
kitlib: a small modelling library for the Combat Calc's 3D miniatures, on top of Blender's bmesh.

A model is built from primitives (boxes, cylinders, spheres, tubes along a path, extruded outlines, cloth sheets),
each with a material name, into ONE mesh per model. The materials are shared by every model of a kit and keep
their names in the GLB, so the app can recolour some of them (view3d/models3d.mjs): `cloak` takes the army's
colour, `plume` the unit's accent.

Units: inches (1 Blender unit = 1"). A model faces +X, its left is +Y, up is +Z, and its origin is the top of its
base, at the base's centre (the app draws the base itself). The glTF export turns this into +X forward, +Y up.
"""
import math
import bmesh
import bpy
from mathutils import Matrix, Vector, Euler

D = math.radians


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgb(h):
    h = h.lstrip('#')
    return tuple(srgb_to_linear(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4))


def xf(at=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1)):
    """A transform: location, rotation (degrees, XYZ Euler), scale."""
    if isinstance(scale, (int, float)):
        scale = (scale, scale, scale)
    return Matrix.LocRotScale(Vector(at), Euler([D(a) for a in rot], 'XYZ'), Vector(scale))


def make_materials(spec):
    """spec: name -> (hex colour, metallic, roughness[, emission strength]). Returns name -> bpy material."""
    out = {}
    for name, v in spec.items():
        col, metal, rough = v[0], v[1], v[2]
        emit = v[3] if len(v) > 3 else 0.0
        m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get('Principled BSDF')
        rgb = hex_rgb(col)
        bsdf.inputs['Base Color'].default_value = (*rgb, 1.0)
        bsdf.inputs['Metallic'].default_value = metal
        bsdf.inputs['Roughness'].default_value = rough
        if emit:
            bsdf.inputs['Emission Color'].default_value = (*rgb, 1.0)
            bsdf.inputs['Emission Strength'].default_value = emit
        m.diffuse_color = (*rgb, 1.0)
        out[name] = m
    return out


class Model:
    """One miniature: parts are added into one bmesh, each face carrying its part's material."""

    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.mats = []
        self.anchors = {}

    # ---- internals
    def _mi(self, mat):
        if mat not in self.mats:
            self.mats.append(mat)
        return self.mats.index(mat)

    def _merge(self, bm2, mat, smooth=True):
        idx = self._mi(mat)
        for f in bm2.faces:
            f.material_index = idx
            f.smooth = smooth
        me = bpy.data.meshes.new('_part')
        bm2.to_mesh(me)
        bm2.free()
        self.bm.from_mesh(me)
        bpy.data.meshes.remove(me)

    @staticmethod
    def _bevel(bm2, width, segments=2, edges=None):
        if width <= 0:
            return
        bmesh.ops.bevel(bm2, geom=list(edges if edges is not None else bm2.edges), offset=width, offset_type='OFFSET',
                        segments=segments, profile=0.5, affect='EDGES', clamp_overlap=True)

    # ---- primitives
    def box(self, size, at=(0, 0, 0), rot=(0, 0, 0), mat='gold', bevel=0.0, seg=1, smooth=True, taper=None):
        """A box of size (x, y, z), centred at `at`. taper: (kx, ky) scale of the top face (a wedge / a trapezoid)."""
        bm2 = bmesh.new()
        bmesh.ops.create_cube(bm2, size=1.0, matrix=Matrix.Diagonal((*size, 1.0)))
        if taper:
            for v in bm2.verts:
                if v.co.z > 0:
                    v.co.x *= taper[0]
                    v.co.y *= taper[1]
        self._bevel(bm2, min(bevel, min(size) * 0.45), seg)
        bmesh.ops.transform(bm2, matrix=xf(at, rot), verts=bm2.verts)
        self._merge(bm2, mat, smooth)

    def cyl(self, r1, r2, h, at=(0, 0, 0), rot=(0, 0, 0), mat='gold', sides=12, bevel=0.0, smooth=True, scale=(1, 1)):
        """A cylinder / cone along local Z: radius r1 at the bottom, r2 at the top, height h, centred at `at`."""
        bm2 = bmesh.new()
        bmesh.ops.create_cone(bm2, cap_ends=True, cap_tris=False, segments=sides, radius1=max(r1, 1e-3),
                              radius2=max(r2, 1e-3), depth=h)
        if scale != (1, 1):
            for v in bm2.verts:
                v.co.x *= scale[0]
                v.co.y *= scale[1]
        if bevel:
            rims = [e for e in bm2.edges if len(e.link_faces) == 2 and abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-6]
            self._bevel(bm2, bevel, 1, rims)
        bmesh.ops.transform(bm2, matrix=xf(at, rot), verts=bm2.verts)
        self._merge(bm2, mat, smooth)

    def sph(self, r, at=(0, 0, 0), rot=(0, 0, 0), mat='gold', seg=12, rings=8, cut=None, smooth=True):
        """An ellipsoid of radii r=(x, y, z). cut: keep only z >= cut * rz (a dome; -1 keeps all)."""
        if isinstance(r, (int, float)):
            r = (r, r, r)
        bm2 = bmesh.new()
        bmesh.ops.create_uvsphere(bm2, u_segments=seg, v_segments=rings, radius=1.0)
        if cut is not None:
            bmesh.ops.bisect_plane(bm2, geom=bm2.verts[:] + bm2.edges[:] + bm2.faces[:], plane_co=(0, 0, cut),
                                   plane_no=(0, 0, 1), clear_inner=True)
            edges = [e for e in bm2.edges if e.is_boundary]
            if edges:
                bmesh.ops.edgeloop_fill(bm2, edges=edges)
        bmesh.ops.transform(bm2, matrix=xf(at, rot, r), verts=bm2.verts)
        self._merge(bm2, mat, smooth)

    def tube(self, pts, radii, mat='gold', sides=8, caps=True, squash=1.0, hint=(0, 1, 0), smooth=True):
        """A tube along the path `pts` with a radius per point (or one radius). squash: the cross-section's size
        along the frame normal (closest to `hint`), relative to the other axis: < 1 flattens it (a plume, a strap)."""
        pts = [Vector(p) for p in pts]
        n = len(pts)
        radii = [radii] * n if isinstance(radii, (int, float)) else list(radii)
        tang = [(pts[min(i + 1, n - 1)] - pts[max(i - 1, 0)]).normalized() for i in range(n)]
        h = Vector(hint)
        nrm = h - h.project(tang[0])
        if nrm.length < 1e-6:
            nrm = tang[0].orthogonal()
        nrm.normalize()
        bm2 = bmesh.new()
        rings = []
        for i in range(n):
            if i:
                axis = tang[i - 1].cross(tang[i])
                if axis.length > 1e-6:
                    nrm = Matrix.Rotation(tang[i - 1].angle(tang[i]), 3, axis.normalized()) @ nrm
            bin_ = tang[i].cross(nrm).normalized()
            r = max(radii[i], 1e-3)
            rings.append([bm2.verts.new(pts[i] + r * (squash * math.cos(a) * nrm + math.sin(a) * bin_))
                          for a in (2 * math.pi * k / sides for k in range(sides))])
        for i in range(n - 1):
            for k in range(sides):
                k2 = (k + 1) % sides
                bm2.faces.new((rings[i][k], rings[i][k2], rings[i + 1][k2], rings[i + 1][k]))
        if caps:
            bm2.faces.new(list(reversed(rings[0])))
            bm2.faces.new(rings[-1])
        bmesh.ops.recalc_face_normals(bm2, faces=bm2.faces[:])
        self._merge(bm2, mat, smooth)

    def slab(self, poly, thick, at=(0, 0, 0), rot=(0, 0, 0), mat='gold', bevel=0.0, smooth=False, scale=1.0):
        """A flat outline poly [(u, v)] in the XZ plane (x = u, z = v), extruded `thick` along Y (centred)."""
        bm2 = bmesh.new()
        vs = [bm2.verts.new((u * scale, -thick / 2, v * scale)) for (u, v) in poly]
        f = bm2.faces.new(vs)
        ext = bmesh.ops.extrude_face_region(bm2, geom=[f])
        bmesh.ops.translate(bm2, vec=(0, thick, 0), verts=[e for e in ext['geom'] if isinstance(e, bmesh.types.BMVert)])
        bmesh.ops.recalc_face_normals(bm2, faces=bm2.faces[:])
        if bevel:
            rim = [e for e in bm2.edges if abs(e.verts[0].co.y - e.verts[1].co.y) < 1e-6]
            self._bevel(bm2, min(bevel, thick * 0.45), 1, rim)
        bmesh.ops.transform(bm2, matrix=xf(at, rot), verts=bm2.verts)
        self._merge(bm2, mat, smooth)

    def sheet(self, fn, nu, nv, thick, mat='cloak', smooth=True):
        """Cloth: the surface fn(u, v) -> (x, y, z) for u, v in [0, 1], given a thickness (solidified)."""
        bm2 = bmesh.new()
        grid = [[bm2.verts.new(fn(i / (nu - 1), j / (nv - 1))) for i in range(nu)] for j in range(nv)]
        for j in range(nv - 1):
            for i in range(nu - 1):
                bm2.faces.new((grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]))
        bmesh.ops.solidify(bm2, geom=bm2.faces[:], thickness=thick)
        bmesh.ops.recalc_face_normals(bm2, faces=bm2.faces[:])
        self._merge(bm2, mat, smooth)

    def mirror_y(self, fn, *args, **kw):
        """Call fn(side, ...) for the left (+1) and the right (-1) side."""
        for s in (1, -1):
            fn(s, *args, **kw)

    # ---- result
    def build(self, materials, collection=None, sharp_deg=38):
        me = bpy.data.meshes.new(self.name)
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[:])
        self.bm.to_mesh(me)
        self.bm.free()
        for m in self.mats:
            me.materials.append(materials[m])
        me.set_sharp_from_angle(angle=D(sharp_deg))
        obj = bpy.data.objects.new(self.name, me)
        (collection or bpy.context.scene.collection).objects.link(obj)
        lo = [min(v.co[i] for v in me.vertices) for i in range(3)]
        hi = [max(v.co[i] for v in me.vertices) for i in range(3)]
        tris = sum(len(p.vertices) - 2 for p in me.polygons)
        return obj, {'min': lo, 'max': hi, 'tris': tris}


def leaf(length, width, base=0.0, tip_frac=0.62, n=6):
    """A blade outline along +v: a leaf (spear head / sword point). base: half width at v=0."""
    pts = [(-base, 0.0)]
    for i in range(1, n + 1):
        t = i / (n + 1)
        w = width / 2 * math.sin(math.pi * min(1.0, t / tip_frac) / 2) if t < tip_frac else width / 2 * (1 - (t - tip_frac) / (1 - tip_frac)) ** 0.8
        pts.append((-max(w, base), t * length))
    pts.append((0.0, length))
    right = [(-u, v) for (u, v) in reversed(pts[:-1])]
    return pts + right


def ellipse(rx, ry, n=16, cx=0.0, cy=0.0):
    return [(cx + rx * math.cos(2 * math.pi * i / n), cy + ry * math.sin(2 * math.pi * i / n)) for i in range(n)]
