"""
Adeptus Custodes model kit for the Combat Calc's 3D Board (server/public/calc/models/custodes.glb).

Original low-poly miniatures, modelled here from primitives (kitlib.py): golden guardians with plumed helms, spears,
axes, blades and cloaks; the Anathema Psykana; jetbikes, dreadnoughts, grav-tanks, aircraft and tracked tanks. No
scan, mesh or texture of any existing miniature is used: every shape is this script's. Same licence as the repo.

Run (Blender 4.2+, headless; server/tools/build-models.mjs runs this and compresses the result):
  blender -b --factory-startup --python server/tools/blender/custodes_kit.py -- \
      [--out DIR] [--preview /path/preview.png] [--only id,id]
Writes DIR/custodes.glb (one node per model, named by its id) and DIR/custodes-kit.mjs (which datasheet uses which
model, and each model's size: read by scene3d.mjs, without WebGL).
"""
import json
import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True   # (no __pycache__ next to the scripts in the repo)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kitlib import Model, make_materials, xf, leaf, D  # noqa: E402

KIT_VERSION = 2
MM = 1 / 25.4

# name -> (sRGB colour, metallic, roughness[, emission]). The app recolours three: cloak (cloth) and livery (painted
# panels on vehicles, walkers and jetbikes) take the army's colour, so whose tank is whose shows; plume the unit's
# accent. (The metals are not mirror-smooth: a flat roof would mirror the app's reflection room's lights white.)
MATS = {
    'gold': ('#d9a441', 1.0, 0.4),
    'bronze': ('#8c5a22', 1.0, 0.44),
    'dark': ('#24262b', 0.35, 0.55),
    'steel': ('#9aa3ad', 1.0, 0.36),
    'livery': ('#8e1b17', 0.25, 0.5),
    'blade': ('#bcd7f0', 0.7, 0.2, 0.25),
    'glow': ('#76f3ff', 0.0, 0.4, 3.0),
    'cloak': ('#8e1b17', 0.0, 0.82),
    'plume': ('#b3261e', 0.0, 0.9),
    'leather': ('#4b2f1d', 0.0, 0.75),
    'black': ('#141518', 0.1, 0.6),
}


def frame(origin, zdir, ydir=(1, 0, 0)):
    """A transform whose +Z is zdir and +Y (as near as can be) ydir, at origin."""
    z = Vector(zdir).normalized()
    y = Vector(ydir)
    y = (y - y.project(z)).normalized()
    x = y.cross(z)
    m = Matrix((x, y, z)).transposed().to_4x4()
    m.translation = Vector(origin)
    return m


class Grp:
    """Parts added inside `with Grp(model, matrix):` are moved by matrix (they are built in a local frame)."""

    def __init__(self, m, matrix):
        self.m, self.mx = m, matrix

    def __enter__(self):
        self.m.bm.verts.ensure_lookup_table()
        self.start = len(self.m.bm.verts)
        return self.m

    def __exit__(self, *a):
        import bmesh
        self.m.bm.verts.ensure_lookup_table()
        bmesh.ops.transform(self.m.bm, matrix=self.mx, verts=self.m.bm.verts[self.start:])


def hslab(m, pts, thick, z, mat='gold', bevel=0.0):
    """A flat horizontal plate from an outline [(x, y)] (a wing, a deck), `thick` thick, centred at height z."""
    m.slab([(x, -y) for (x, y) in pts], thick, at=(0, 0, z), rot=(90, 0, 0), mat=mat, bevel=bevel)


def ring(m, c, rx, ry, r, rot=(0, 0, 0), mat='bronze', n=18):
    with Grp(m, xf(c, rot)):
        m.tube([(rx * math.cos(a), ry * math.sin(a), 0) for a in [2 * math.pi * i / n for i in range(n + 1)]], r, mat=mat,
               sides=5, caps=False)


# =====================================================================================================================
# Weapons, in a local frame: the grip at the origin, the haft / blade along +Z, blade flats facing ±Y
# =====================================================================================================================
def spear(m, below=1.0, above=1.15, blade=0.5, bolter=True, head='blade', haft='dark'):
    """A guardian spear: haft, gilded bands, a bolter housing under a long leaf blade."""
    m.tube([(0, 0, -below), (0, 0, above)], 0.022, mat=haft, sides=6)
    m.sph(0.04, at=(0, 0, -below), mat='gold', seg=6, rings=4)
    for z in (-below * 0.45, above * 0.55):
        m.cyl(0.031, 0.031, 0.045, at=(0, 0, z), mat='gold', sides=6)
    if bolter:
        m.box((0.075, 0.07, 0.17), at=(0, 0.035, above - 0.14), mat='gold', bevel=0.02)
        m.cyl(0.017, 0.017, 0.16, at=(0, 0.075, above - 0.05), mat='dark', sides=6)
    m.box((0.18, 0.05, 0.045), at=(0, 0, above + 0.01), mat='gold', bevel=0.015)
    if head == 'blade':
        m.slab(leaf(blade, 0.14, base=0.03, n=4), 0.026, at=(0, 0, above + 0.02), mat='blade')
    else:  # a slim tip that glows (adrasite / pyrithite)
        m.slab(leaf(blade, 0.09, base=0.02, tip_frac=0.4, n=4), 0.024, at=(0, 0, above + 0.02), mat='glow')


def axe(m, below=0.9, above=1.2, size=1.0):
    """A castellan axe: long haft, a broad crescent blade on one side and a spike on the other, a bolter."""
    s = size
    m.tube([(0, 0, -below), (0, 0, above + 0.3 * s)], 0.025, mat='dark', sides=6)
    m.sph(0.04, at=(0, 0, -below), mat='gold', seg=6, rings=4)
    m.cyl(0.032, 0.032, 0.045, at=(0, 0, -below * 0.4), mat='gold', sides=6)
    m.cyl(0.032, 0.032, 0.045, at=(0, 0, above * 0.5), mat='gold', sides=6)
    crescent = [(0.03, -0.08), (0.16, -0.2), (0.3, -0.27), (0.38, -0.1), (0.41, 0.08), (0.37, 0.25), (0.28, 0.38),
                (0.15, 0.3), (0.07, 0.17), (0.03, 0.12)]
    m.slab([(u * s, v * s) for u, v in crescent], 0.04, at=(0, 0, above), mat='steel', bevel=0.01)
    edge = [(0.3, -0.27), (0.38, -0.1), (0.41, 0.08), (0.37, 0.25), (0.28, 0.38)]
    m.tube([(u * s + 0.012, 0, above + v * s) for u, v in edge], 0.016, mat='blade', sides=4)
    m.box((0.1, 0.06, 0.3 * s), at=(0.02, 0, above + 0.04 * s), mat='gold', bevel=0.02)
    m.slab([(-0.02, -0.06), (-0.2 * s, 0.03), (-0.02, 0.12)], 0.035, at=(0, 0, above), mat='gold')
    m.slab(leaf(0.22 * s, 0.07, base=0.015, n=3), 0.024, at=(0, 0, above + 0.2 * s), mat='blade')


def sword(m, length=0.62, width=0.1, grip=0.16, guard=0.22, mat='blade'):
    """A blade along +Z from the hand: grip below, crossguard, the blade."""
    m.cyl(0.022, 0.022, grip, at=(0, 0, -grip / 2 + 0.03), mat='leather', sides=6)
    m.sph(0.035, at=(0, 0, -grip + 0.02), mat='gold', seg=6, rings=4)
    m.box((guard, 0.05, 0.045), at=(0, 0, 0.07), mat='gold', bevel=0.015)
    m.slab(leaf(length, width, base=width * 0.42, tip_frac=0.85, n=4), 0.026, at=(0, 0, 0.09), mat=mat)


def gun(m, length=0.62, bore=0.03, body=(0.36, 0.09, 0.14), mag=True, twin=False):
    """A rifle along +X from the trigger hand (the origin)."""
    bx, by, bz = body
    m.box((bx, by, bz), at=(bx * 0.25, 0, 0.02), mat='gold', bevel=0.02)
    m.box((0.14, by * 0.8, 0.1), at=(-bx * 0.32, 0, -0.01), mat='dark', bevel=0.02)   # stock
    for o in ((-0.025, 0.025) if twin else (0,)):
        m.cyl(bore, bore, length - bx * 0.5, at=(bx * 0.25 + length / 2, o, 0.05), rot=(0, 90, 0), mat='dark', sides=6)
    if mag:
        m.box((0.07, by * 0.7, 0.12), at=(bx * 0.2, 0, -0.1), rot=(0, -12, 0), mat='dark', bevel=0.015)


def flamer(m):
    m.box((0.32, 0.09, 0.12), at=(0.06, 0, 0.02), mat='gold', bevel=0.02)
    m.cyl(0.045, 0.045, 0.2, at=(0.0, 0, -0.08), rot=(0, 90, 0), mat='dark', sides=8)       # fuel canister
    m.cyl(0.028, 0.034, 0.32, at=(0.36, 0, 0.05), rot=(0, 90, 0), mat='dark', sides=6)
    m.cyl(0.04, 0.03, 0.05, at=(0.53, 0, 0.05), rot=(0, 90, 0), mat='bronze', sides=6)
    m.sph(0.022, at=(0.57, 0, 0.05), mat='glow', seg=6, rings=4)


def shield(m, h=0.56, w=0.38, bulge=0.06, mat='gold'):
    """A praesidium shield facing +Y (local), centred at the origin: a domed oval plate, a rim and a heraldic bird."""
    m.sph((w / 2, bulge, h / 2), mat=mat, seg=14, rings=8)
    ring(m, (0, bulge * 0.12, 0), w / 2, h / 2, 0.018, rot=(90, 0, 0))
    m.slab(eagle(0.18), 0.02, at=(0, bulge * 0.9, 0.02), mat='bronze')


def eagle(span=0.16):
    """A small heraldic bird with spread wings (an outline, u across, v up)."""
    s = span / 0.17
    half = [(0.0, 0.07), (0.03, 0.06), (0.06, 0.09), (0.12, 0.11), (0.17, 0.1), (0.13, 0.07), (0.16, 0.05),
            (0.1, 0.03), (0.13, 0.0), (0.06, 0.0), (0.03, -0.05), (0.0, -0.07)]
    return [(u * s, v * s) for u, v in half] + [(-u * s, v * s) for u, v in reversed(half[1:-1])]


# =====================================================================================================================
# Figures (a guardian stands 2" to the top of the helm; z of the waist = 1)
# =====================================================================================================================
POSES = {
    # joints of each arm: shoulder, elbow, wrist (the right arm is -Y). Hands hold weapons at the wrists.
    'spear': {'R': [(0.0, -0.36, 1.42), (0.03, -0.44, 1.16), (0.19, -0.42, 1.06)],
              'L': [(0.0, 0.36, 1.42), (0.0, 0.44, 1.16), (0.13, 0.41, 0.99)]},
    'shield': {'R': [(0.0, -0.36, 1.42), (0.03, -0.44, 1.16), (0.19, -0.42, 1.06)],
               'L': [(0.0, 0.36, 1.42), (0.05, 0.45, 1.17), (0.24, 0.39, 1.12)]},
    'two_hand': {'R': [(0.0, -0.36, 1.42), (0.12, -0.42, 1.14), (0.27, -0.17, 1.02)],
                 'L': [(0.0, 0.36, 1.42), (0.16, 0.35, 1.18), (0.25, 0.02, 1.2)]},
    'rifle': {'R': [(0.0, -0.36, 1.42), (-0.03, -0.4, 1.15), (0.16, -0.22, 1.06)],
              'L': [(0.0, 0.36, 1.42), (0.2, 0.3, 1.2), (0.42, -0.1, 1.12)]},
    'gun_arm': {'R': [(0.0, -0.4, 1.42), (0.05, -0.47, 1.14), (0.3, -0.47, 1.1)],
                'L': [(0.0, 0.4, 1.42), (0.03, 0.47, 1.14), (0.2, 0.47, 0.98)]},
    'raised': {'R': [(0.0, -0.36, 1.42), (0.06, -0.48, 1.6), (0.18, -0.42, 1.86)],
               'L': [(0.0, 0.36, 1.42), (0.0, 0.44, 1.16), (0.13, 0.41, 0.99)]},
    'aim': {'R': [(0.0, -0.36, 1.42), (0.16, -0.42, 1.32), (0.43, -0.34, 1.38)],
            'L': [(0.0, 0.36, 1.42), (0.0, 0.44, 1.16), (0.13, 0.41, 0.99)]},
    'guard': {'R': [(0.0, -0.36, 1.42), (0.08, -0.45, 1.16), (0.27, -0.4, 1.12)],
              'L': [(0.0, 0.36, 1.42), (0.05, 0.45, 1.17), (0.24, 0.39, 1.12)]},
}


def arm(m, joints, b=1.0, gauntlet='gold'):
    sh, el, wr = [Vector(j) for j in joints]
    m.tube([sh, el], (0.085 * b, 0.075 * b), mat='gold', sides=8)
    m.sph(0.07 * b, at=el, mat='gold', seg=8, rings=6)
    d = (wr - el).normalized()
    m.tube([el + d * 0.03, wr - d * 0.03], (0.078 * b, 0.096 * b), mat=gauntlet, sides=8)
    m.sph(0.06 * b, at=wr + d * 0.03, mat='dark', seg=6, rings=5)


def legs(m, b=1.0, stride=0.07):
    for s in (1, -1):
        kx, ax = (stride, 0.06) if s > 0 else (0.0, -0.05)
        hip, knee, ankle = Vector((0, s * 0.115 * b, 0.92)), Vector((kx, s * 0.14 * b, 0.52)), Vector((ax, s * 0.155 * b, 0.11))
        m.tube([hip, knee], (0.13 * b, 0.105 * b), mat='gold', sides=8)
        m.tube([knee, ankle], (0.105 * b, 0.088 * b), mat='gold', sides=8)
        m.sph((0.088, 0.082 * b, 0.1), at=(kx + 0.065, s * 0.14 * b, 0.53), mat='gold', seg=8, rings=6)
        tilt = math.degrees(math.atan2(kx - ax, 0.41))
        m.box((0.05, 0.12 * b, 0.28), at=((kx + ax) / 2 + 0.078, s * 0.148 * b, 0.31), rot=(0, tilt, 0), mat='gold', bevel=0.02)
        m.box((0.32, 0.145 * b, 0.1), at=(ax + 0.07, s * 0.158 * b, 0.06), mat='gold', bevel=0.035, taper=(0.75, 0.85))
        m.box((0.33, 0.15 * b, 0.025), at=(ax + 0.07, s * 0.158 * b, 0.013), mat='dark')


def skirt(m, b=1.0, length=0.32, tabard=True, z=1.0):
    m.box((0.28, 0.32 * b, 0.16), at=(0, 0, z - 0.07), mat='gold', bevel=0.05)
    m.cyl(0.2, 0.2, 0.07, at=(0, 0, z), mat='bronze', sides=12, scale=(1.0, 1.12 * b))
    m.box((0.035, 0.09, 0.07), at=(0.205, 0, z), mat='gold', bevel=0.012)
    for a in (40, 90, 140, -40, -90, -140):
        r = 0.2 * (1.06 if abs(a) == 90 else 1.0)
        m.box((0.026, 0.15 * b, length), at=(r * math.cos(D(a)), r * math.sin(D(a)) * b, z - 0.03 - length / 2),
              rot=(0, -13, a), mat='gold', bevel=0.012)
    if tabard:
        m.sheet(lambda u, v: ((0.215 + 0.06 * v + 0.012 * math.sin(u * math.pi * 3)), (u - 0.5) * 0.17 * (1 + 0.3 * v), z - 0.02 - v * 0.6),
                4, 5, 0.018, mat='cloak')


def torso(m, b=1.0, z=1.0, pack=True):
    m.cyl(0.155 * b, 0.19 * b, 0.16, at=(0, 0, z + 0.1), mat='dark', sides=10)
    m.box((0.07, 0.21 * b, 0.15), at=(0.13, 0, z + 0.1), mat='gold', bevel=0.03)
    m.sph((0.2, 0.27 * b, 0.2), at=(0.03, 0, z + 0.32), mat='gold', seg=12, rings=8)
    m.box((0.1, 0.36 * b, 0.22), at=(0.14, 0, z + 0.35), rot=(0, -8, 0), mat='gold', bevel=0.05, taper=(1.0, 1.12))
    m.slab(eagle(0.17 * b), 0.02, at=(0.2, 0, z + 0.36), rot=(0, -8, 90), mat='bronze')
    m.cyl(0.12, 0.1, 0.1, at=(0.01, 0, z + 0.57), mat='bronze', sides=10)
    if pack:
        m.box((0.15, 0.32 * b, 0.27), at=(-0.2, 0, z + 0.37), mat='gold', bevel=0.05)
        for s in (1, -1):
            m.cyl(0.03, 0.035, 0.1, at=(-0.27, s * 0.09 * b, z + 0.52), mat='dark', sides=6)


def pauldrons(m, b=1.0, size=1.0, z=1.47, y=0.34):
    """Layered shoulder shells: a broad dome with a gilded rim over a second plate."""
    k = size
    for s in (1, -1):
        c = Vector((0.0, s * y * b, z))
        m.sph((0.2 * k, 0.16 * k * b, 0.12 * k), at=c + Vector((0, s * 0.03 * k, -0.075 * k)), rot=(-s * 30, 0, 0), mat='gold',
              seg=10, rings=6, cut=-0.2)
        m.sph((0.21 * k, 0.17 * k * b, 0.15 * k), at=c, rot=(-s * 22, 0, 0), mat='gold', seg=12, rings=7, cut=-0.15)
        ring(m, c + Vector((0, s * 0.006, -0.02 * k)), 0.205 * k, 0.168 * k * b, 0.02 * k, rot=(-s * 22, 0, 0))


def helm(m, z=1.71, crest='crest'):
    """The tall plumed helm. crest: 'crest' (a guard's), 'tall' (a captain's, long down the back), 'none'."""
    m.sph((0.115, 0.1, 0.14), at=(0.025, 0, z + 0.01), mat='gold', seg=10, rings=8)
    m.box((0.06, 0.15, 0.13), at=(0.11, 0, z - 0.02), mat='gold', bevel=0.025, taper=(1.0, 1.2))
    m.box((0.03, 0.125, 0.026), at=(0.142, 0, z + 0.01), mat='dark')
    m.box((0.03, 0.06, 0.04), at=(0.14, 0, z - 0.06), mat='bronze', bevel=0.01)
    m.box((0.18, 0.025, 0.07), at=(0.0, 0, z + 0.14), mat='gold', bevel=0.012)       # the crest's ridge
    if crest == 'crest':
        m.tube([(0.11, 0, z + 0.12), (0.05, 0, z + 0.27), (-0.07, 0, z + 0.29), (-0.18, 0, z + 0.19), (-0.24, 0, z + 0.02),
                (-0.25, 0, z - 0.07)], (0.03, 0.06, 0.066, 0.058, 0.04, 0.015), mat='plume', sides=7, squash=0.45)
        return z + 0.35
    if crest == 'tall':
        m.tube([(0.12, 0, z + 0.12), (0.06, 0, z + 0.34), (-0.08, 0, z + 0.37), (-0.21, 0, z + 0.24), (-0.29, 0, z + 0.02),
                (-0.32, 0, z - 0.24)], (0.03, 0.068, 0.075, 0.064, 0.045, 0.015), mat='plume', sides=7, squash=0.45)
        return z + 0.43
    return z + 0.16


def cloak(m, b=1.0, top=1.5, length=1.42, flare=0.45, sway=0.0):
    def fn(u, v):
        w = 2 * u - 1
        y = w * (0.31 * b + flare * v)
        x = -0.17 - 0.16 * v + 0.15 * w * w * (1 - v) ** 2 + 0.03 * math.sin(u * math.pi * 6) * v + sway * v * v
        return (x, y, top - v * length)
    m.sheet(fn, 9, 6, 0.022, mat='cloak')
    for s in (1, -1):
        m.sph(0.05, at=(0.1, s * 0.22 * b, top + 0.03), mat='gold', seg=6, rings=4)


def custodian(m, pose='spear', crest='crest', b=1.0, cloak_=False, tabard=True, pack=True, pz=1.0):
    legs(m, b)
    skirt(m, b, tabard=tabard)
    torso(m, b, pack=pack)
    pauldrons(m, b, size=pz)
    m.anchors['head'] = (0.0, 0.0, helm(m, crest=crest))
    for side in ('R', 'L'):
        arm(m, POSES[pose][side], b)
    if cloak_:
        cloak(m, b)
    return POSES[pose]


def terminator(m, pose='two_hand', crest='crest', cloak_=False):
    """Allarus plate: broader, heavier legs and pauldrons, a carapace over the shoulders."""
    for s in (1, -1):
        kx, ax = (0.06, 0.05) if s > 0 else (0.0, -0.04)
        hip, knee, ankle = Vector((0, s * 0.14, 0.9)), Vector((kx, s * 0.17, 0.5)), Vector((ax, s * 0.18, 0.12))
        m.tube([hip, knee], (0.155, 0.13), mat='gold', sides=8)
        m.tube([knee, ankle], (0.135, 0.115), mat='gold', sides=8)
        m.sph((0.11, 0.1, 0.12), at=(kx + 0.07, s * 0.17, 0.52), mat='gold', seg=8, rings=6)
        m.box((0.36, 0.17, 0.13), at=(ax + 0.07, s * 0.18, 0.07), mat='gold', bevel=0.04, taper=(0.75, 0.85))
        m.box((0.37, 0.18, 0.03), at=(ax + 0.07, s * 0.18, 0.015), mat='dark')
    skirt(m, 1.25, length=0.36, z=0.99)
    m.cyl(0.18, 0.23, 0.18, at=(0, 0, 1.1), mat='dark', sides=10, scale=(1, 1.15))
    m.sph((0.24, 0.34, 0.24), at=(0.04, 0, 1.34), mat='gold', seg=12, rings=8)
    m.box((0.12, 0.44, 0.26), at=(0.16, 0, 1.34), rot=(0, -6, 0), mat='gold', bevel=0.06, taper=(1.0, 1.1))
    m.slab(eagle(0.22), 0.02, at=(0.235, 0, 1.36), rot=(0, -6, 90), mat='bronze')
    m.box((0.22, 0.5, 0.34), at=(-0.17, 0, 1.42), mat='gold', bevel=0.07)                    # carapace / power plant
    for s in (1, -1):
        m.cyl(0.04, 0.045, 0.12, at=(-0.27, s * 0.12, 1.63), mat='dark', sides=6)
    m.cyl(0.13, 0.11, 0.08, at=(0.04, 0, 1.56), mat='bronze', sides=10)
    pauldrons(m, 1.0, size=1.32, z=1.5, y=0.42)
    m.anchors['head'] = (0.0, 0.0, helm(m, z=1.67, crest=crest))
    joints = {k: [(x, y * 1.14, z) for (x, y, z) in v] for k, v in POSES[pose].items()}
    for side in ('R', 'L'):
        arm(m, joints[side], 1.3)
    if cloak_:
        cloak(m, 1.35, top=1.56, length=1.45, flare=0.5)
    return joints


def sister(m, pose='rifle', hair=True, cloak_=False, robe=True):
    """A Sister of Silence: slimmer, gilded plate over a black bodyglove, a tall topknot, a long robe."""
    S = 0.8
    with Grp(m, Matrix.Diagonal((S, S, S, 1.0))):
        for s in (1, -1):
            kx, ax = (0.05, 0.05) if s > 0 else (0.0, -0.04)
            hip, knee, ankle = Vector((0, s * 0.09, 0.92)), Vector((kx, s * 0.11, 0.52)), Vector((ax, s * 0.12, 0.11))
            m.tube([hip, knee], (0.095, 0.075), mat='black', sides=8)
            m.tube([knee, ankle], (0.075, 0.065), mat='gold', sides=8)
            m.sph((0.06, 0.06, 0.07), at=(kx + 0.05, s * 0.11, 0.53), mat='gold', seg=8, rings=5)
            m.box((0.27, 0.11, 0.08), at=(ax + 0.06, s * 0.12, 0.05), mat='gold', bevel=0.03, taper=(0.75, 0.85))
        if robe:
            # the robe: a panel in front and one behind, hanging from the belt to the shins
            for f in (1, -1):
                m.sheet(lambda u, v, f=f: (f * (0.15 + 0.09 * v) + 0.012 * math.sin(u * math.pi * 5) * v,
                                           (u - 0.5) * (0.24 + 0.16 * v), 0.97 - v * 0.74), 5, 5, 0.02, mat='cloak')
        m.cyl(0.15, 0.15, 0.07, at=(0, 0, 0.98), mat='bronze', sides=12, scale=(1, 1.1))
        m.cyl(0.13, 0.16, 0.22, at=(0, 0, 1.1), mat='black', sides=10)
        m.sph((0.15, 0.2, 0.17), at=(0.02, 0, 1.32), mat='gold', seg=10, rings=8)
        m.box((0.07, 0.26, 0.18), at=(0.11, 0, 1.33), rot=(0, -8, 0), mat='gold', bevel=0.04, taper=(1.0, 1.1))
        m.cyl(0.09, 0.08, 0.1, at=(0.0, 0, 1.52), mat='black', sides=8)
        for s in (1, -1):
            m.sph((0.13, 0.11, 0.09), at=(0, s * 0.25, 1.45), rot=(-s * 24, 0, 0), mat='gold', seg=10, rings=6, cut=-0.2)
        # head: a hood-like helm with a black mask over the mouth, and the topknot
        m.sph((0.095, 0.085, 0.11), at=(0.01, 0, 1.66), mat='gold', seg=10, rings=7)
        m.sph((0.07, 0.075, 0.06), at=(0.07, 0, 1.6), mat='black', seg=8, rings=5)
        m.box((0.02, 0.1, 0.022), at=(0.1, 0, 1.68), mat='dark')
        if hair:
            m.tube([(-0.01, 0, 1.75), (-0.02, 0, 1.9), (-0.09, 0, 1.96), (-0.17, 0, 1.88), (-0.21, 0, 1.7), (-0.2, 0, 1.52)],
                   (0.04, 0.05, 0.045, 0.036, 0.024, 0.01), mat='plume', sides=7, squash=0.8)
        joints = {k: [(x, y * 0.72, z) for (x, y, z) in v] for k, v in POSES[pose].items()}
        for side in ('R', 'L'):
            arm(m, joints[side], 0.72, gauntlet='gold')
        if cloak_:
            cloak(m, 0.75, top=1.5, length=1.38, flare=0.4)
    m.anchors['head'] = (0.0, 0.0, S * (1.97 if hair else 1.78))
    return {k: [tuple(S * c for c in j) for j in v] for k, v in joints.items()}


def wrist(j, side='R'):
    return Vector(j[side][2])


def upright(j):
    """The frame of a haft held upright in the right hand."""
    return frame(wrist(j) + Vector((0.03, 0, -0.02)), (0, 0, 1), (1, 0, 0))


# =====================================================================================================================
# Infantry and characters
# =====================================================================================================================
def m_custodian_guard(m):
    with Grp(m, upright(custodian(m, 'spear'))):
        spear(m, below=1.0, above=1.12)


def m_sentinel_guard(m):
    """Sentinel blade (a broadsword with a bolter in the guard) and a praesidium shield."""
    j = custodian(m, 'guard')
    with Grp(m, frame(wrist(j) + Vector((0.02, 0, 0.0)), (0.25, -0.05, 1), (1, 0, 0))):
        sword(m, length=0.78, width=0.12, grip=0.16, guard=0.24)
        m.box((0.06, 0.06, 0.16), at=(0, 0.05, 0.18), mat='dark', bevel=0.015)
    with Grp(m, frame(wrist(j, 'L') + Vector((0.1, 0.03, -0.06)), (0, 0, 1), (0.95, 0.3, 0))):
        shield(m)


def m_guard_adrasite(m):
    with Grp(m, upright(custodian(m, 'spear'))):
        spear(m, below=1.0, above=1.05, blade=0.42, head='glow', haft='gold')


def m_custodian_warden(m):
    with Grp(m, upright(custodian(m, 'spear'))):
        axe(m, below=1.0, above=1.1)


def m_sagittarum(m):
    j = custodian(m, 'rifle')
    with Grp(m, xf(wrist(j) + Vector((0.02, 0, 0.0)), (0, -6, 0))):
        gun(m, length=0.78, body=(0.42, 0.1, 0.15), twin=True)


def jump_pack(m):
    """Twin thrusters and swept fins on the back."""
    m.box((0.2, 0.36, 0.34), at=(-0.24, 0, 1.36), mat='gold', bevel=0.06)
    for s in (1, -1):
        m.cyl(0.075, 0.06, 0.36, at=(-0.3, s * 0.13, 1.16), mat='gold', sides=8)
        m.cyl(0.06, 0.07, 0.06, at=(-0.3, s * 0.13, 0.95), mat='dark', sides=8)
        m.sph(0.045, at=(-0.3, s * 0.13, 0.91), mat='glow', seg=6, rings=4)
        m.slab([(0.0, 0.0), (-0.12, 0.3), (-0.42, 0.5), (-0.36, 0.3), (-0.5, 0.2), (-0.3, 0.04)], 0.025,
               at=(-0.26, s * 0.19, 1.42), rot=(-s * 40, 0, 0), mat='gold')


def m_venatari(m):
    j = custodian(m, 'raised', pack=False)
    jump_pack(m)
    with Grp(m, frame(wrist(j), (0.35, 0, 1), (1, 0, 0))):
        spear(m, below=0.45, above=0.75, blade=0.36, bolter=False)


def m_venatari_kd(m):
    """Venatari with kinetic destroyers: jump pack, a heavy pistol aimed, a small shield on the arm."""
    j = custodian(m, 'aim', pack=False)
    jump_pack(m)
    with Grp(m, xf(wrist(j) + Vector((0.02, 0, 0.02)), (0, -5, 0))):
        m.box((0.3, 0.1, 0.14), at=(0.08, 0, 0.03), mat='gold', bevel=0.025)
        m.box((0.08, 0.08, 0.14), at=(-0.02, 0, -0.08), rot=(0, -15, 0), mat='dark', bevel=0.02)
        m.cyl(0.04, 0.04, 0.2, at=(0.3, 0, 0.06), rot=(0, 90, 0), mat='dark', sides=8)
        m.sph(0.03, at=(0.41, 0, 0.06), mat='glow', seg=6, rings=4)


def m_allarus(m):
    j = terminator(m, 'two_hand')
    rw, lw = wrist(j, 'R'), wrist(j, 'L')
    with Grp(m, frame(rw, lw - rw, (1, 0, 0))):
        axe(m, below=0.7, above=1.45, size=1.1)


def m_aquilon(m):
    j = terminator(m, 'gun_arm')
    rw = wrist(j, 'R')       # a heavy twin bolt cannon over the right forearm
    m.box((0.46, 0.2, 0.2), at=(rw.x + 0.05, rw.y, rw.z + 0.08), mat='gold', bevel=0.04)
    for o in (-0.05, 0.05):
        m.cyl(0.035, 0.035, 0.32, at=(rw.x + 0.42, rw.y + o, rw.z + 0.1), rot=(0, 90, 0), mat='dark', sides=6)
    m.box((0.12, 0.12, 0.1), at=(rw.x - 0.1, rw.y, rw.z + 0.22), mat='dark', bevel=0.02)
    lw = wrist(j, 'L')       # a great gauntlet on the left
    m.box((0.24, 0.2, 0.22), at=(lw.x + 0.06, lw.y, lw.z - 0.04), mat='gold', bevel=0.05)
    m.box((0.08, 0.18, 0.16), at=(lw.x + 0.2, lw.y, lw.z - 0.08), mat='dark', bevel=0.03)
    m.sph(0.04, at=(lw.x + 0.2, lw.y, lw.z + 0.02), mat='glow', seg=6, rings=4)


def m_aquilon_talons(m):
    j = terminator(m, 'gun_arm')
    rw = wrist(j, 'R')       # a twin bolt cannon over the right forearm
    m.box((0.4, 0.2, 0.18), at=(rw.x + 0.03, rw.y, rw.z + 0.08), mat='gold', bevel=0.04)
    for o in (-0.05, 0.05):
        m.cyl(0.03, 0.03, 0.28, at=(rw.x + 0.36, rw.y + o, rw.z + 0.1), rot=(0, 90, 0), mat='dark', sides=6)
    lw = wrist(j, 'L')       # power talons: long blades from a heavy gauntlet
    m.box((0.22, 0.2, 0.2), at=(lw.x + 0.04, lw.y, lw.z - 0.02), mat='gold', bevel=0.05)
    for t in (-1, 0, 1):
        m.slab(leaf(0.42, 0.06, base=0.025, tip_frac=0.7, n=3), 0.022, at=(lw.x + 0.12, lw.y + t * 0.06, lw.z - 0.06),
               rot=(0, 110, 0), mat='blade')


def m_shield_captain(m):
    with Grp(m, upright(custodian(m, 'spear', crest='tall', cloak_=True))):
        spear(m, below=1.0, above=1.2, blade=0.55)


def m_shield_captain_allarus(m):
    with Grp(m, upright(terminator(m, 'spear', crest='tall', cloak_=True))):
        spear(m, below=1.0, above=1.25, blade=0.55)


def m_blade_champion(m):
    j = custodian(m, 'two_hand', crest='tall', cloak_=True)
    rw, lw = wrist(j, 'R'), wrist(j, 'L')
    with Grp(m, frame(rw, lw - rw, (1, 0, 0))):
        sword(m, length=1.05, width=0.13, grip=0.3, guard=0.26)


def m_trajann(m):
    with Grp(m, upright(custodian(m, 'spear', crest='tall', cloak_=True, b=1.05, pz=1.1))):
        axe(m, below=1.0, above=1.3, size=1.15)
    # a gilded laurel round the helm
    ring(m, (0.02, 0, 1.83), 0.11, 0.1, 0.014, mat='gold')


def m_valerian(m):
    j = custodian(m, 'shield', crest='tall', cloak_=True)
    with Grp(m, upright(j)):
        spear(m, below=1.0, above=1.15, blade=0.5)
    with Grp(m, frame(wrist(j, 'L') + Vector((0.1, 0.03, -0.06)), (0, 0, 1), (0.95, 0.3, 0))):
        shield(m)


def m_prosecutor(m):
    j = sister(m, 'rifle')
    with Grp(m, xf(wrist(j) + Vector((0.01, 0, 0)), (0, -5, 0), 0.82)):
        gun(m, length=0.6, bore=0.026, body=(0.32, 0.08, 0.12))


def m_vigilator(m):
    j = sister(m, 'two_hand')
    rw, lw = wrist(j, 'R'), wrist(j, 'L')
    with Grp(m, frame(rw, lw - rw, (1, 0, 0))):
        sword(m, length=0.95, width=0.12, grip=0.26, guard=0.22, mat='steel')


def m_witchseeker(m):
    j = sister(m, 'rifle')
    with Grp(m, xf(wrist(j) + Vector((0.01, 0, 0)), (0, -5, 0), 0.82)):
        flamer(m)


def m_knight_centura(m):
    j = sister(m, 'two_hand', cloak_=True)
    rw, lw = wrist(j, 'R'), wrist(j, 'L')
    with Grp(m, frame(rw, lw - rw, (1, 0, 0))):
        sword(m, length=1.0, width=0.13, grip=0.26, guard=0.24, mat='blade')


def m_aleya(m):
    j = sister(m, 'two_hand', cloak_=True)
    rw, lw = wrist(j, 'R'), wrist(j, 'L')
    with Grp(m, frame(rw, lw - rw, (1, 0, 0))):
        sword(m, length=1.1, width=0.15, grip=0.28, guard=0.28, mat='steel')


# =====================================================================================================================
# Jetbikes (75 x 42 mm oval: the long axis is x, the bike faces +x)
# =====================================================================================================================
def jetbike(m, weapon='lance', captain=False, heavy=False):
    zs = 0.95                       # the seat
    m.cyl(0.05, 0.05, 0.5, at=(0, 0, 0.25), mat='dark', sides=6)                                 # flight stand
    m.cyl(0.12, 0.09, 0.08, at=(0, 0, 0.54), mat='gold', sides=8)
    # the hull: a long tapered body, a raised seat, engines behind
    m.tube([(1.38, 0, 0.62), (1.05, 0, 0.68), (0.45, 0, 0.72), (-0.25, 0, 0.74), (-0.9, 0, 0.78), (-1.15, 0, 0.8)],
           (0.03, 0.13, 0.2, 0.24, 0.24, 0.18), mat='gold', sides=8, squash=1.35)
    m.box((0.5, 0.3, 0.12), at=(-0.15, 0, zs - 0.1), mat='livery', bevel=0.04)                   # saddle
    for s in (1, -1):
        m.tube([(-0.2, s * 0.26, 0.8), (-0.7, s * 0.3, 0.82), (-1.28, s * 0.3, 0.84)], (0.12, 0.14, 0.13), mat='gold', sides=8)
        m.cyl(0.1, 0.11, 0.06, at=(-1.32, s * 0.3, 0.84), rot=(0, 90, 0), mat='dark', sides=8)
        m.cyl(0.08, 0.08, 0.02, at=(-1.36, s * 0.3, 0.84), rot=(0, 90, 0), mat='glow', sides=8)
        m.slab([(0.0, 0.0), (0.5, -0.05), (0.85, -0.18), (0.4, -0.2), (0.0, -0.12)], 0.025, at=(0.35, s * 0.2, 0.68),
               rot=(s * 15, 0, 0), mat='gold')                                                     # side vanes
        m.slab([(0.0, 0.0), (-0.4, 0.3), (-0.6, 0.28), (-0.45, 0.0)], 0.025, at=(-0.75, s * 0.32, 0.95), rot=(-s * 20, 0, 0),
               mat='livery')                                                                        # tail fins
        m.box((0.16, 0.06, 0.04), at=(0.42, s * 0.22, zs - 0.42), mat='dark', bevel=0.01)          # footrests
    m.slab(eagle(0.32), 0.03, at=(1.15, 0, 0.75), rot=(0, -30, 90), mat='bronze')                 # prow
    if heavy:      # a heavy bolt cannon under the nose
        m.box((0.4, 0.2, 0.16), at=(0.85, 0, 0.52), mat='dark', bevel=0.03)
        for o in (-0.05, 0.05):
            m.cyl(0.035, 0.035, 0.5, at=(1.25, o, 0.52), rot=(0, 90, 0), mat='dark', sides=6)
    else:          # twin bolters
        for s in (1, -1):
            m.cyl(0.025, 0.025, 0.4, at=(1.0, s * 0.12, 0.6), rot=(0, 90, 0), mat='dark', sides=6)
    # the rider, sitting
    zw = zs + 0.02
    with Grp(m, xf((-0.12, 0, zw - 1.0))):
        torso(m, 1.0, pack=True)
        pauldrons(m, 1.0)
        m.anchors['head'] = (-0.12, 0.0, zw - 1.0 + helm(m, z=1.71, crest='tall' if captain else 'crest'))
        if captain:
            cloak(m, 1.0, top=1.5, length=0.95, flare=0.35, sway=-0.25)
    for s in (1, -1):
        hip, knee, foot = Vector((-0.12, s * 0.13, zs + 0.02)), Vector((0.3, s * 0.22, zs - 0.02)), Vector((0.42, s * 0.24, zs - 0.38))
        m.tube([hip, knee], (0.12, 0.1), mat='gold', sides=8)
        m.tube([knee, foot], (0.1, 0.085), mat='gold', sides=8)
        m.sph(0.09, at=knee + Vector((0.04, 0, 0.02)), mat='gold', seg=8, rings=5)
        m.box((0.24, 0.12, 0.09), at=foot + Vector((0.08, 0, -0.03)), mat='gold', bevel=0.03)
    # left hand on the handlebar, the right holds the lance forward
    arm(m, [(-0.12, 0.36, zw + 0.42), (0.1, 0.44, zw + 0.18), (0.42, 0.22, zw + 0.12)])
    arm(m, [(-0.12, -0.36, zw + 0.42), (0.05, -0.46, zw + 0.2), (0.3, -0.4, zw + 0.2)])
    m.tube([(0.4, 0.2, zw + 0.06), (0.4, -0.2, zw + 0.06)], 0.025, mat='dark', sides=6)
    if weapon == 'lance':
        with Grp(m, frame(Vector((0.32, -0.4, zw + 0.2)), (1, 0, 0.22), (0, 0, 1))):
            spear(m, below=0.45, above=1.3, blade=0.5, bolter=False)


def m_vertus(m):
    jetbike(m, 'lance')


def m_captain_jetbike(m):
    jetbike(m, 'lance', captain=True)


def m_agamatus(m):
    jetbike(m, None, heavy=True)


# =====================================================================================================================
# Walkers
# =====================================================================================================================
def walker(m, k=1.0, right='fist', left='gun', wide=1.0, crest=True):
    """A Contemptor-style dreadnought: armoured legs, a rounded sarcophagus body, great shoulder domes."""
    def P(x, y, z):
        return (x * k, y * k * wide, z * k)
    for s in (1, -1):
        hip, knee, ankle = Vector(P(0, s * 0.3, 1.2)), Vector(P(0.16, s * 0.38, 0.72)), Vector(P(0.0, s * 0.4, 0.2))
        m.tube([hip, knee], (0.19 * k, 0.16 * k), mat='gold', sides=8)
        m.tube([knee, ankle], (0.17 * k, 0.14 * k), mat='gold', sides=8)
        m.sph((0.17 * k, 0.15 * k, 0.18 * k), at=knee + Vector((0.08 * k, 0, 0.02 * k)), mat='gold', seg=10, rings=6)
        m.box((0.64 * k, 0.32 * k, 0.2 * k), at=P(0.1, s * 0.41, 0.1), mat='gold', bevel=0.06 * k, taper=(0.7, 0.85))
        for t in (-1, 1):
            m.box((0.2 * k, 0.1 * k, 0.12 * k), at=P(0.46, s * 0.41 + t * 0.1, 0.06), mat='dark', bevel=0.02 * k)
    m.box((0.5 * k, 0.72 * k * wide, 0.3 * k), at=P(0, 0, 1.22), mat='dark', bevel=0.06 * k)
    for a in (35, -35, 90, -90, 145, -145):
        m.box((0.04 * k, 0.26 * k, 0.42 * k), at=P(0.36 * math.cos(D(a)), 0.4 * math.sin(D(a)), 1.1), rot=(0, -10, a),
              mat='gold', bevel=0.015 * k)
    m.sph((0.48 * k, 0.56 * k * wide, 0.5 * k), at=P(-0.02, 0, 1.78), mat='gold', seg=14, rings=9)
    m.box((0.24 * k, 0.5 * k, 0.62 * k), at=P(0.4, 0, 1.75), rot=(0, -6, 0), mat='gold', bevel=0.08 * k, taper=(1.0, 1.15))
    m.slab(eagle(0.34 * k), 0.03 * k, at=P(0.53, 0, 1.92), rot=(0, -6, 90), mat='bronze')
    m.box((0.05 * k, 0.24 * k, 0.24 * k), at=P(0.53, 0, 1.62), rot=(0, -6, 0), mat='dark', bevel=0.02 * k)
    m.box((0.4 * k, 0.6 * k * wide, 0.5 * k), at=P(-0.4, 0, 1.9), mat='livery', bevel=0.08 * k)      # power plant
    # a tabard hanging at the front, under the sarcophagus
    m.sheet(lambda u, v: (k * (0.36 + 0.07 * v + 0.012 * math.sin(u * math.pi * 3)), k * wide * (u - 0.5) * 0.3 * (1 + 0.25 * v),
                          k * (1.18 - v * 0.62)), 4, 5, 0.022 * k, mat='cloak')
    for s in (1, -1):
        m.cyl(0.06 * k, 0.07 * k, 0.3 * k, at=P(-0.55, s * 0.18, 2.25), mat='dark', sides=8)
    # the head, low between the shoulders, with a plume
    hz = 2.28
    m.sph((0.13 * k, 0.12 * k, 0.13 * k), at=P(0.28, 0, hz), mat='gold', seg=10, rings=7)
    m.box((0.04 * k, 0.12 * k, 0.03 * k), at=P(0.4, 0, hz + 0.01), mat='glow')
    top = hz + 0.15
    if crest:
        m.tube([P(0.36, 0, hz + 0.1), P(0.3, 0, hz + 0.27), P(0.15, 0, hz + 0.3), P(0.02, 0, hz + 0.18), P(-0.05, 0, hz)],
               (0.03 * k, 0.07 * k, 0.07 * k, 0.05 * k, 0.02 * k), mat='plume', sides=7, squash=0.45)
        top = hz + 0.32
    m.anchors['head'] = (0.28 * k, 0.0, top * k)
    # shoulders and arms
    for s, kind in ((1, left), (-1, right)):
        sh = Vector(P(0.0, s * 0.68, 2.0))
        m.sph((0.32 * k, 0.28 * k, 0.28 * k), at=sh, rot=(-s * 15, 0, 0), mat='gold', seg=12, rings=7, cut=-0.25)
        ring(m, sh + Vector((0, 0, -0.04 * k)), 0.31 * k, 0.27 * k, 0.03 * k, rot=(-s * 15, 0, 0))
        el = Vector(P(0.12, s * 0.76, 1.55))
        m.tube([sh, el], (0.16 * k, 0.14 * k), mat='dark', sides=8)
        m.sph(0.15 * k, at=el, mat='gold', seg=8, rings=6)
        if kind == 'fist':
            m.box((0.46 * k, 0.3 * k, 0.32 * k), at=el + Vector((0.28 * k, 0, -0.08 * k)), rot=(0, 10, 0), mat='gold', bevel=0.06 * k)
            m.box((0.22 * k, 0.32 * k, 0.26 * k), at=el + Vector((0.58 * k, 0, -0.16 * k)), rot=(0, 25, 0), mat='dark', bevel=0.05 * k)
            for t in (-1, 0, 1):
                m.box((0.16 * k, 0.07 * k, 0.07 * k), at=el + Vector((0.72 * k, t * 0.1 * k, -0.26 * k)), rot=(0, 50, 0), mat='dark', bevel=0.02 * k)
        elif kind == 'gun':           # a twin cannon along the forearm
            m.box((0.6 * k, 0.3 * k, 0.3 * k), at=el + Vector((0.3 * k, 0, -0.05 * k)), mat='gold', bevel=0.06 * k)
            for o in (-0.07, 0.07):
                m.cyl(0.055 * k, 0.055 * k, 0.5 * k, at=el + Vector((0.8 * k, o * k, -0.05 * k)), rot=(0, 90, 0), mat='dark', sides=8)
            m.box((0.2 * k, 0.16 * k, 0.12 * k), at=el + Vector((0.2 * k, 0, 0.17 * k)), mat='dark', bevel=0.03 * k)
        elif kind == 'lance':         # a long dread-spear
            with Grp(m, frame(el + Vector((0.2 * k, 0, -0.05 * k)), (1, 0, 0.18), (0, 0, 1))):
                m.box((0.36 * k, 0.3 * k, 0.3 * k), at=(0, 0, 0.0), mat='gold', bevel=0.05 * k)
                m.tube([(0, 0, 0.1 * k), (0, 0, 1.3 * k)], 0.05 * k, mat='dark', sides=6)
                m.slab(leaf(0.7 * k, 0.24 * k, base=0.05 * k, n=4), 0.05 * k, at=(0, 0, 1.28 * k), mat='blade')
        elif kind == 'blade':         # a great blade
            with Grp(m, frame(el + Vector((0.25 * k, 0, -0.1 * k)), (0.55, 0, 1), (1, 0, 0))):
                m.box((0.3 * k, 0.28 * k, 0.32 * k), at=(0, 0, -0.1 * k), mat='gold', bevel=0.05 * k)
                m.slab(leaf(1.5 * k, 0.26 * k, base=0.11 * k, tip_frac=0.85, n=4), 0.05 * k, at=(0, 0, 0.05 * k), mat='blade')
        elif kind == 'shield':        # a great tower shield
            with Grp(m, frame(el + Vector((0.38 * k, 0.1 * s * k, -0.15 * k)), (0, 0, 1), (1, 0.2 * s, 0))):
                m.sph((0.45 * k, 0.1 * k, 0.7 * k), mat='gold', seg=14, rings=8)
                ring(m, (0, 0.012 * k, 0), 0.45 * k, 0.7 * k, 0.03 * k, rot=(90, 0, 0))
                m.slab(eagle(0.4 * k), 0.03 * k, at=(0, 0.1 * k, 0.05 * k), mat='bronze')


def m_contemptor(m):
    walker(m, 1.0, right='gun', left='fist')


def m_achillus(m):
    walker(m, 1.0, right='lance', left='gun')


def m_galatus(m):
    walker(m, 1.0, right='blade', left='shield')


def m_telemon(m):
    walker(m, 1.45, right='gun', left='fist', wide=1.15)
    k = 1.45                 # a missile pod over the carapace
    m.box((0.5 * k, 0.4 * k, 0.24 * k), at=(-0.25 * k, 0, 2.5 * k), mat='gold', bevel=0.05 * k)
    for o in (-0.1, 0.1):
        m.cyl(0.05 * k, 0.05 * k, 0.3 * k, at=(0.05 * k, o * k, 2.52 * k), rot=(0, 90, 0), mat='dark', sides=6)


# =====================================================================================================================
# Grav vehicles (oval flying bases), aircraft (a 160 mm round base) and tracked hulls (no base)
# =====================================================================================================================
def stand(m, h, r=0.08):
    m.cyl(r, r, h, at=(0, 0, h / 2), mat='dark', sides=8)
    m.cyl(r * 2.2, r * 1.4, 0.12, at=(0, 0, h - 0.04), mat='gold', sides=10)


def grav_hull(m, profile, width, side_profile=None, plates=((0.9, 0.0),), z_plates=0.0):
    """A floating hull: its side outline extruded across, armour skirts along the sides, grav plates beneath."""
    m.slab(profile, width, mat='gold', bevel=0.08)
    if side_profile:
        for s in (1, -1):
            m.slab(side_profile, 0.16, at=(0, s * (width / 2 + 0.06), 0), mat='gold', bevel=0.04)
            xs = [p[0] for p in side_profile]
            m.box((max(xs) - min(xs) - 0.4, 0.04, 0.12), at=((max(xs) + min(xs)) / 2, s * (width / 2 + 0.15), z_plates + 0.32), mat='livery')
    for (x, y) in plates:
        m.cyl(width * 0.32, width * 0.36, 0.1, at=(x, y, z_plates), mat='dark', sides=12, scale=(1.3, 1.0))
        m.cyl(width * 0.22, width * 0.22, 0.02, at=(x, y, z_plates - 0.05), mat='glow', sides=12, scale=(1.3, 1.0))


def m_caladius(m):
    stand(m, 0.95)
    grav_hull(m, [(-2.9, 1.0), (2.3, 1.0), (2.95, 1.28), (2.25, 1.72), (-1.9, 1.9), (-2.9, 1.65)], 2.4,
              side_profile=[(-2.7, 0.95), (2.0, 0.95), (2.55, 1.2), (1.9, 1.5), (-2.5, 1.55)],
              plates=((1.1, 0), (-1.5, 0)), z_plates=0.92)
    m.box((1.5, 1.15, 0.42), at=(-0.35, 0, 2.1), mat='gold', bevel=0.1, taper=(0.85, 0.85))          # turret
    m.box((0.5, 0.5, 0.2), at=(-0.65, 0, 2.38), mat='livery', bevel=0.05)
    for o in (-0.2, 0.2):
        m.cyl(0.075, 0.075, 2.5, at=(1.2, o, 2.12), rot=(0, 90, 0), mat='dark', sides=8)
        m.cyl(0.1, 0.1, 0.18, at=(2.4, o, 2.12), rot=(0, 90, 0), mat='gold', sides=8)
    m.slab(eagle(0.6), 0.04, at=(2.45, 0, 1.5), rot=(0, -38, 90), mat='bronze')
    m.anchors['head'] = (0.0, 0.0, 2.5)


def m_coronus(m):
    stand(m, 0.95)
    grav_hull(m, [(-3.0, 1.0), (2.4, 1.0), (3.05, 1.32), (2.2, 1.95), (-2.5, 2.35), (-3.0, 2.05)], 2.6,
              side_profile=[(-2.8, 0.95), (2.1, 0.95), (2.6, 1.25), (1.9, 1.6), (-2.6, 1.7)],
              plates=((1.2, 0), (-1.6, 0)), z_plates=0.92)
    for s in (1, -1):        # side gun pods
        m.box((0.9, 0.45, 0.4), at=(0.6, s * 1.62, 1.55), mat='gold', bevel=0.08)
        for o in (-0.09, 0.09):
            m.cyl(0.06, 0.06, 0.8, at=(1.35, s * 1.62 + o, 1.58), rot=(0, 90, 0), mat='dark', sides=8)
    m.box((0.9, 0.8, 0.3), at=(-0.6, 0, 2.5), mat='livery', bevel=0.08, taper=(0.85, 0.85))
    for o in (-0.1, 0.1):
        m.cyl(0.05, 0.05, 1.1, at=(0.3, o, 2.52), rot=(0, 90, 0), mat='dark', sides=6)
    m.box((0.06, 1.4, 0.7), at=(-3.02, 0, 1.6), mat='dark', bevel=0.02)                                 # rear hatch
    m.slab(eagle(0.6), 0.04, at=(2.5, 0, 1.55), rot=(0, -38, 90), mat='bronze')
    m.anchors['head'] = (0.0, 0.0, 2.7)


def m_pallas(m):
    stand(m, 0.62, r=0.06)
    grav_hull(m, [(-1.75, 0.72), (1.45, 0.72), (1.9, 0.92), (1.35, 1.22), (-1.2, 1.35), (-1.75, 1.15)], 1.45,
              side_profile=[(-1.6, 0.7), (1.3, 0.7), (1.65, 0.9), (1.2, 1.1), (-1.5, 1.15)],
              plates=((0.6, 0), (-0.9, 0)), z_plates=0.66)
    m.box((0.7, 0.6, 0.26), at=(-0.25, 0, 1.48), mat='livery', bevel=0.06, taper=(0.85, 0.85))
    for o in (-0.1, 0.1):
        m.cyl(0.045, 0.045, 1.3, at=(0.6, o, 1.5), rot=(0, 90, 0), mat='dark', sides=6)
    m.slab(eagle(0.4), 0.03, at=(1.6, 0, 1.0), rot=(0, -38, 90), mat='bronze')
    m.anchors['head'] = (0.0, 0.0, 1.7)


def aircraft(m, k=1.0, gunship=True):
    z = 2.7
    stand(m, z - 0.3, r=0.1)
    if gunship:   # the Ares: slim, a heavy cannon under the nose
        prof = [(-3.6, z - 0.15), (2.6, z - 0.25), (3.7, z + 0.05), (2.9, z + 0.45), (-2.6, z + 0.75), (-3.7, z + 0.45)]
        width, span = 1.5, 3.9
    else:         # the Orion: a bulky dropship
        prof = [(-3.6, z - 0.35), (2.4, z - 0.35), (3.4, z + 0.1), (2.6, z + 0.75), (-2.8, z + 1.0), (-3.7, z + 0.6)]
        width, span = 2.2, 3.6
    m.slab(prof, width, mat='gold', bevel=0.12)
    m.box((0.9, width * 0.7, 0.3), at=(2.55, 0, z + 0.48 if gunship else z + 0.82), rot=(0, 14, 0), mat='glow', bevel=0.05)   # canopy
    wing = [(1.0, 0.6), (-0.3, span), (-1.3, span + 0.1), (-1.5, span - 0.3), (-1.1, 0.6)]
    for s in (1, -1):
        hslab(m, [(x, s * y) for x, y in wing], 0.12, z + 0.2, mat='gold', bevel=0.03)
        m.tube([(0.6, s * 1.15, z + 0.2), (-0.3, s * 1.2, z + 0.25), (-2.3, s * 1.2, z + 0.3)], (0.25, 0.36, 0.32), mat='gold', sides=10)
        m.cyl(0.3, 0.32, 0.1, at=(-2.36, s * 1.2, z + 0.3), rot=(0, 90, 0), mat='dark', sides=10)
        m.cyl(0.24, 0.24, 0.02, at=(-2.42, s * 1.2, z + 0.3), rot=(0, 90, 0), mat='glow', sides=10)
        m.slab([(0, 0), (-0.9, 1.1), (-1.3, 1.1), (-0.9, 0)], 0.08, at=(-2.4, s * 0.55, z + 0.55), rot=(-s * 25, 0, 0), mat='livery')
        m.cyl(0.05, 0.05, 0.7, at=(-0.2, s * (span - 0.3), z + 0.1), rot=(0, 90, 0), mat='dark', sides=6)   # wing guns
    if gunship:
        m.box((1.0, 0.7, 0.5), at=(2.6, 0, z - 0.4), mat='dark', bevel=0.08)
        m.cyl(0.18, 0.22, 1.4, at=(3.6, 0, z - 0.42), rot=(0, 90, 0), mat='dark', sides=10)
        m.cyl(0.25, 0.25, 0.18, at=(4.3, 0, z - 0.42), rot=(0, 90, 0), mat='gold', sides=10)
    else:
        m.box((2.2, 1.6, 0.4), at=(-0.4, 0, z - 0.45), mat='dark', bevel=0.08)                          # troop bay
        for s in (1, -1):
            m.cyl(0.06, 0.06, 0.8, at=(2.3, s * 0.5, z - 0.3), rot=(0, 90, 0), mat='dark', sides=6)
    m.slab(eagle(0.7), 0.05, at=(3.0, 0, z + 0.2), rot=(0, -40, 90), mat='bronze')
    m.anchors['head'] = (0.0, 0.0, z + 1.1)


def m_ares(m):
    aircraft(m, gunship=True)


def m_orion(m):
    aircraft(m, gunship=False)


def tracks(m, L, W, H, y, w=0.62, rhomboid=True):
    """A track unit: its side outline (a rhomboid over the top, or a low run), dark, with a gilded side plate."""
    if rhomboid:
        prof = [(-L / 2, 0.55), (-L / 2 + 0.5, 0.0), (L / 2 - 0.5, 0.0), (L / 2, 0.55), (L / 2 - 0.85, H), (-L / 2 + 0.8, H)]
        plate = [(-L / 2 + 0.6, 0.45), (L / 2 - 0.6, 0.45), (L / 2 - 0.4, 0.7), (L / 2 - 1.0, H - 0.2), (-L / 2 + 0.95, H - 0.2), (-L / 2 + 0.35, 0.7)]
    else:
        prof = [(-L / 2, 0.45), (-L / 2 + 0.35, 0.0), (L / 2 - 0.4, 0.0), (L / 2, 0.5), (L / 2 - 0.35, H), (-L / 2 + 0.3, H)]
        plate = [(-L / 2 + 0.45, 0.35), (L / 2 - 0.5, 0.35), (L / 2 - 0.2, 0.55), (L / 2 - 0.5, H - 0.12), (-L / 2 + 0.45, H - 0.12)]
    for s in (1, -1):
        m.slab(prof, w, at=(0, s * y, 0), mat='dark', bevel=0.05)
        m.slab(plate, 0.08, at=(0, s * (y + w / 2 + 0.02), 0), mat='gold', bevel=0.03)


def m_land_raider(m):
    L, W = 7.0, 3.4
    tracks(m, L, W, 2.35, y=1.35, w=0.7)
    m.slab([(-3.2, 0.5), (2.9, 0.5), (3.4, 1.05), (2.6, 2.1), (-2.8, 2.3), (-3.2, 2.0)], 2.0, mat='gold', bevel=0.1)   # hull
    m.box((3.0, 1.6, 0.35), at=(-0.6, 0, 2.45), mat='livery', bevel=0.08)
    m.box((0.6, 0.6, 0.3), at=(0.6, 0, 2.75), mat='dark', bevel=0.06)                                 # top gun
    for o in (-0.1, 0.1):
        m.cyl(0.045, 0.045, 0.6, at=(1.1, o, 2.8), rot=(0, 90, 0), mat='dark', sides=6)
    for s in (1, -1):       # sponsons with twin cannons
        m.box((1.1, 0.6, 0.75), at=(0.4, s * 2.0, 1.45), mat='gold', bevel=0.1)
        for o in (-0.1, 0.1):
            m.cyl(0.06, 0.06, 1.2, at=(1.4, s * 2.05, 1.5 + o), rot=(0, 90, 0), mat='dark', sides=6)
    m.slab([(0, 0), (0.6, 0.3), (0.6, 1.2), (0, 1.4)], 1.3, at=(3.15, 0, 0.5), mat='dark', bevel=0.04)  # assault ramp
    m.slab(eagle(0.8), 0.05, at=(3.62, 0, 1.25), rot=(0, -10, 90), mat='bronze')
    m.anchors['head'] = (0.0, 0.0, 3.0)


def m_rhino(m):
    L, W = 4.8, 2.9
    tracks(m, L, W, 1.4, y=1.05, w=0.55, rhomboid=False)
    m.slab([(-2.3, 0.35), (1.9, 0.35), (2.45, 1.0), (1.6, 1.95), (-2.2, 1.95), (-2.35, 1.75)], 1.6, mat='gold', bevel=0.08)
    m.box((1.0, 0.8, 0.15), at=(-0.3, 0, 2.02), mat='livery', bevel=0.04)                                 # hatch
    m.box((0.3, 0.25, 0.2), at=(0.5, 0, 2.08), mat='dark', bevel=0.04)
    for o in (-0.05, 0.05):
        m.cyl(0.03, 0.03, 0.4, at=(0.8, o, 2.12), rot=(0, 90, 0), mat='dark', sides=6)
    m.slab(eagle(0.6), 0.05, at=(2.18, 0, 1.4), rot=(0, -40, 90), mat='bronze')
    m.box((0.05, 1.1, 0.9), at=(-2.36, 0, 1.0), mat='dark', bevel=0.02)
    m.anchors['head'] = (0.0, 0.0, 2.3)


# id -> (builder, datasheet names, base: diameter mm | (long, short) mm oval | None (a hull), kind)
MODELS = {
    # Codex (11th edition) names first, then the names of the earlier datasheets (older lists, Legends)
    'custodian_guard': (m_custodian_guard, ['Custodian Guard Sodality', 'Custodian Guard', 'Gilded Blades Custodian Guard'], 40, 'infantry'),
    'sentinel_guard': (m_sentinel_guard, ['Sentinel Guard Sodality'], 40, 'infantry'),
    'guard_adrasite': (m_guard_adrasite, ['Custodian Guard with Adrasite and Pyrithite Spears'], 40, 'infantry'),
    'custodian_warden': (m_custodian_warden, ['Custodian Wardens', 'Gilded Blades Custodian Wardens'], 40, 'infantry'),
    'sagittarum': (m_sagittarum, ['Sagittarum Custodians'], 40, 'infantry'),
    'venatari': (m_venatari, ['Venatari with Verutum Lances', 'Venatari Custodians'], 40, 'infantry'),
    'venatari_kd': (m_venatari_kd, ['Venatari with Kinetic Destroyers'], 40, 'infantry'),
    'allarus': (m_allarus, ['Allarus Custodians', 'Gilded Blades Allarus Custodians'], 40, 'infantry'),
    'aquilon': (m_aquilon, ['Aquilon Terminators with Solarite Power Gauntlets', 'Aquilon Custodians'], 40, 'infantry'),
    'aquilon_talons': (m_aquilon_talons, ['Aquilon Terminators with Solarite Power Talons'], 40, 'infantry'),
    'shield_captain': (m_shield_captain, ['Shield-Captain'], 40, 'infantry'),
    'shield_captain_allarus': (m_shield_captain_allarus, ['Shield-Captain in Allarus Terminator Armour'], 40, 'infantry'),
    'blade_champion': (m_blade_champion, ['Blade Champion', 'Tristraen of the Gilded Blades'], 40, 'infantry'),
    'trajann': (m_trajann, ['Trajann Valoris'], 40, 'infantry'),
    'valerian': (m_valerian, ['Valerian'], 40, 'infantry'),
    'prosecutor': (m_prosecutor, ['Prosecutor Squad', 'Prosecutors'], 32, 'infantry'),
    'vigilator': (m_vigilator, ['Vigilator Squad', 'Vigilators'], 32, 'infantry'),
    'witchseeker': (m_witchseeker, ['Witchseeker Squad', 'Witchseekers'], 32, 'infantry'),
    'knight_centura': (m_knight_centura, ['Knight-Centura'], 32, 'infantry'),
    'aleya': (m_aleya, ['Aleya'], 32, 'infantry'),
    'vertus_praetor': (m_vertus, ['Gyrfalcon Jetbike Sodality', 'Vertus Praetors'], (75, 42), 'mounted'),
    'captain_jetbike': (m_captain_jetbike, ['Shield-Captain on Dawneagle Jetbike'], (75, 42), 'mounted'),
    'agamatus': (m_agamatus, ['Agamatus Custodians'], (75, 42), 'mounted'),
    'contemptor': (m_contemptor, ['Venerable Contemptor Dreadnought'], 60, 'walker'),
    'contemptor_achillus': (m_achillus, ['Contemptor-Achillus Dreadnought'], 60, 'walker'),
    'contemptor_galatus': (m_galatus, ['Contemptor-Galatus Dreadnought'], 60, 'walker'),
    'telemon': (m_telemon, ['Telemon Heavy Dreadnought'], 100, 'walker'),
    'caladius': (m_caladius, ['Caladius Grav-Tank', 'Caladius Annihilator Grav-Tank'], (150, 95), 'vehicle'),
    'coronus': (m_coronus, ['Coronus Grav-Carrier'], (150, 95), 'vehicle'),
    'pallas': (m_pallas, ['Pallas Grav-Attack'], (105, 70), 'vehicle'),
    'ares': (m_ares, ['Ares Gunship'], 160, 'aircraft'),
    'orion': (m_orion, ['Orion Assault Dropship'], 160, 'aircraft'),
    'land_raider': (m_land_raider, ['Venerable Land Raider'], None, 'vehicle'),
    'rhino': (m_rhino, ['Anathema Psykana Rhino'], None, 'vehicle'),
}


# =====================================================================================================================
def args():
    a = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    o = {'out': os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'public', 'calc', 'models'), 'preview': None, 'only': None}
    for i, k in enumerate(a):
        if k in ('--out', '--preview', '--only'):
            o[k[2:]] = a[i + 1]
    return o


def base_r(base):
    if base is None:
        return None
    return (base * MM / 2, base * MM / 2) if isinstance(base, (int, float)) else (base[0] * MM / 2, base[1] * MM / 2)


def main():
    o = args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mats = make_materials(MATS)
    kit = bpy.data.collections.new('kit')
    bpy.context.scene.collection.children.link(kit)
    only = set(o['only'].split(',')) if o['only'] else None
    info = {}
    for mid, (fn, names, base, kind) in MODELS.items():
        if only and mid not in only:
            continue
        m = Model(mid)
        fn(m)
        obj, st = m.build(mats, kit)
        lo, hi = st['min'], st['max']
        head = m.anchors.get('head', (0.0, 0.0, hi[2]))
        info[mid] = {'names': names, 'base': base, 'kind': kind, 'tris': st['tris'], 'h': round(hi[2], 3),
                     'head': [round(v, 3) for v in head],
                     'min': [round(v, 3) for v in lo], 'max': [round(v, 3) for v in hi]}
        print(f'[kit] {mid}: {st["tris"]} tris, {hi[2]:.2f}" tall, head at {head[2]:.2f}"')
    os.makedirs(o['out'], exist_ok=True)
    if not only:
        glb = os.path.join(o['out'], 'custodes.glb')
        bpy.ops.export_scene.gltf(filepath=glb, export_format='GLB', use_selection=False, export_apply=True,
                                  export_texcoords=False, export_normals=True, export_materials='EXPORT', export_yup=True,
                                  export_extras=False, export_cameras=False, export_lights=False)
        write_manifest(o['out'], info)
    if o['preview']:
        preview(kit, info, o['preview'])


def write_manifest(out, info):
    by_name = {n.lower(): mid for mid, v in info.items() for n in v['names']}
    models = {mid: {k: v[k] for k in ('kind', 'base', 'h', 'head', 'min', 'max', 'tris')} for mid, v in info.items()}
    body = json.dumps({'id': 'custodes', 'file': 'custodes.glb', 'version': KIT_VERSION, 'byName': by_name, 'models': models}, indent=1)
    js = ('// GENERATED by server/tools/blender/custodes_kit.py (Blender): do not edit by hand, run\n'
          '// server/tools/build-models.mjs again. The Adeptus Custodes model kit of the 3D Board: custodes.glb holds one\n'
          '// node per model, named by its id; this says which datasheet uses which model (byName, lower case) and each\n'
          '// model\'s size in inches as built (Blender axes: x forward, y left, z up; the GLB is +x forward, +y up):\n'
          '// h its height, head the top of its head (markers go over it), min / max its bounds. Read by scene3d.mjs (no\n'
          '// WebGL) and models3d.mjs.\n'
          f'export const CUSTODES_KIT = {body};\n')
    with open(os.path.join(out, 'custodes-kit.mjs'), 'w') as f:
        f.write(js)
    print(f'[kit] wrote custodes.glb and custodes-kit.mjs: {len(info)} models, {sum(v["tris"] for v in info.values())} tris')


def preview(kit, info, path, per_row=6):
    """A Cycles render of the kit in rows, each model on its base, seen from the front-left (to check the shapes)."""
    import bmesh
    scene = bpy.context.scene
    cells = []
    for mid, v in info.items():
        r = base_r(v['base']) or ((v['max'][0] - v['min'][0]) / 2, (v['max'][1] - v['min'][1]) / 2)
        cells.append((mid, r, max(2.6, 2 * r[0] + 0.8, 2 * r[1] + 0.8)))
    rows = [cells[i:i + per_row] for i in range(0, len(cells), per_row)]
    width = max(sum(c[2] for c in row) for row in rows)
    depth = 0.0
    for row in rows:
        y = -sum(c[2] for c in row) / 2
        rowd = max(max(c[1]) * 2 + 1.6 for c in row)
        for mid, r, w in row:
            y += w / 2
            obj = bpy.data.objects[mid]
            obj.location = (-depth, y, 0.12 if info[mid]['base'] else 0.0)
            if info[mid]['base']:
                bm = bmesh.new()
                bmesh.ops.create_cone(bm, cap_ends=True, segments=40, radius1=1, radius2=1, depth=0.12,
                                      matrix=Matrix.Diagonal((r[0], r[1], 1, 1)))
                me = bpy.data.meshes.new(mid + '_base')
                bm.to_mesh(me)
                bm.free()
                b = bpy.data.objects.new(mid + '_base', me)
                b.location = (-depth, y, 0.06)
                scene.collection.objects.link(b)
            y += w / 2
        depth += max(rowd, 3.6)
    ground = bpy.data.meshes.new('ground')
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=400)
    bm.to_mesh(ground)
    bm.free()
    scene.collection.objects.link(bpy.data.objects.new('ground', ground))
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    scene.collection.objects.link(cam)
    cz = -(depth - 3.6) / 2
    cam.location = (40.0, 14.0, 26.0 + depth * 0.2)
    cam.data.type = 'ORTHO'
    cam.data.ortho_scale = max(width, depth * 1.6) * 1.02
    look = Vector((cz, 0, 1.0)) - cam.location
    cam.rotation_euler = look.to_track_quat('-Z', 'Y').to_euler()
    scene.camera = cam
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy = 3.0
    sun.rotation_euler = (D(40), D(25), D(70))
    scene.collection.objects.link(sun)
    world = bpy.data.worlds.new('w')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.42, 0.45, 0.5, 1)
    scene.world = world
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 32
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 1800
    scene.render.resolution_y = int(1800 * min(1.2, max(0.45, depth * 1.6 / max(width, depth * 1.6) * 0.75)))
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    print(f'[kit] preview: {path}')


if __name__ == '__main__':
    main()
